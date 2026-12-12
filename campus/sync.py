"""Optional, server-to-server campus eligibility checks. Off unless configured."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from dataclasses import dataclass, field
import hashlib
import hmac
import json
import os
import re
import threading
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException, Request

from .governance import SyncHealth, trusted_event


@dataclass(repr=False)
class _Sync:
    probes: dict = field(default_factory=dict)
    push_key: bytes = b""
    query_key: bytes = b""
    query_url: str = ""
    retry: dict = field(default_factory=dict)
    lock: threading.Lock = field(default_factory=threading.Lock)


def _endpoint(url):
    parts = urlsplit(url)
    if (parts.scheme != "https" or not url.isascii() or not url.isprintable()
            or not re.fullmatch(r"(?:[a-z0-9-]+\.)*sjtu\.edu\.cn(?::443)?", parts.netloc)
            or parts.query or parts.fragment or "\\" in url):
        raise ValueError("资格同步只允许已核准的校方 HTTPS 地址。")
    return url


def _config():
    cfg = _Sync()
    for service in ("push", "query"):
        prefix = "JWX_SYNC_" + service.upper()
        probe = os.getenv(prefix + "_HEALTH_URL", "")
        key = os.getenv(prefix + "_SECRET", "").encode()
        endpoint = os.getenv(prefix + "_URL", "") if service == "query" else ""
        if not (probe or key or endpoint):
            continue
        if len(key) < 32:
            raise ValueError("请为已启用的资格同步通道单独配置密钥。")
        cfg.probes[service] = _endpoint(probe)
        if service == "push":
            cfg.push_key = key
        else:
            cfg.query_url = _endpoint(endpoint)
            if key == cfg.push_key or urlsplit(endpoint).hostname != urlsplit(probe).hostname:
                raise ValueError("资格查询应独立配置，查询与探测须在同一校方主机。")
            cfg.query_key = key
    return cfg


def _signature(key, purpose, stamp, body):
    payload = b"jwx-v1\n" + purpose.encode() + b"\n" + stamp.encode() + b"\n" + body
    return "sha256=" + hmac.new(key, payload, hashlib.sha256).hexdigest()


def _distinct(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError
    return result


async def _event(request, key, now):
    bad = HTTPException(403, "校方事件验证失败。")
    headers = request.headers
    if any(k in headers for k in ("cookie", "origin", "authorization", "sec-fetch-mode")):
        raise bad
    if any(len(headers.getlist(k)) != 1 for k in ("x-jwx-timestamp", "x-jwx-signature", "content-type")):
        raise bad
    stamp, signature = headers["x-jwx-timestamp"], headers["x-jwx-signature"]
    if (not re.fullmatch(r"[0-9]{1,12}", stamp) or abs(now - int(stamp)) > 60
            or not re.fullmatch(r"sha256=[0-9a-f]{64}", signature)
            or headers["content-type"].split(";")[0].strip().lower() != "application/json"):
        raise bad
    raw = bytearray()
    async for part in request.stream():
        if len(part) + len(raw) > 4096:
            raise HTTPException(413, "请求过大。")
        raw.extend(part)
    if not hmac.compare_digest(signature, _signature(key, "disable", stamp, raw)):
        raise bad
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_distinct)
        fields = {"domain", "event_id"}
        if (not isinstance(data, dict) or set(data) not in (fields | {"sub"}, fields | {"subject"})
                or any(not isinstance(x, str) for x in data.values())
                or not re.fullmatch(r"[a-zA-Z0-9_-]{1,96}", data["event_id"])
                or data["domain"] not in ("student", "admin", "all")):
            raise ValueError
        if "subject" in data and not re.fullmatch(r"[a-f0-9]{64}", data["subject"]):
            raise ValueError
        if "sub" in data and (not data["sub"].strip() or not data["sub"].isprintable() or len(data["sub"]) > 255):
            raise ValueError
        return data
    except (TypeError, ValueError, RecursionError):
        raise HTTPException(400, "事件格式无效。") from None


def install(app, store):
    cfg = store._sync = _Sync() if store.preview else _config()
    store.health = SyncHealth(push=bool(cfg.push_key), query=bool(cfg.query_key))
    if not cfg.push_key:
        return

    @app.post("/auth/events", include_in_schema=False)
    async def events(request: Request):
        if getattr(request.state, "domain", "") != "login":
            raise HTTPException(404)
        now = store.now()
        data = await _event(request, cfg.push_key, now)
        subject = data.get("subject") or store.subject(data["sub"])
        event = hashlib.sha256(("push:" + data["event_id"]).encode()).hexdigest()
        with store.tx() as db:
            if trusted_event(db, subject, data["domain"], event, now):
                store.audit(db, "sync", "disable_" + data["domain"], "ok", event)
        return {"ok": True}


def _contact(url, *, headers=None, body=None):
    # Fixed HTTPS endpoints only. Never send browser headers or follow redirects.
    try:
        with httpx.stream("GET" if body is None else "POST", url, headers=headers, content=body,
                          follow_redirects=False, timeout=3, trust_env=False) as response:
            if response.status_code == 204 and body is None:
                return True
            if response.status_code != 200:
                return None
            raw = bytearray()
            for chunk in response.iter_bytes():
                if len(raw) + len(chunk) > 4096:
                    return None
                raw.extend(chunk)
            answer = json.loads(raw, object_pairs_hook=_distinct)
            value = answer.get("healthy" if body is None else "eligible") if isinstance(answer, dict) else None
            return value if type(value) is bool else None
    except (httpx.HTTPError, OSError, ValueError, RecursionError):
        return None


def _probe(store, cfg):
    for name in store.health.probes_due(store.now()):
        healthy = _contact(cfg.probes[name]) is True
        now = store.now()
        health = deepcopy(store.health)
        count = health.report(name, healthy, now)
        with store.tx() as db:
            if not healthy:
                store.audit(db, "sync", "health_" + name, "warning" if count == 1 else "degraded")
            elif store.health.mode != health.mode:
                store.audit(db, "sync", "health_" + name, "recovered")
            if health.limit < store.health.limit:
                db.execute("UPDATE sessions SET absolute=min(absolute,started+?)", (health.limit,))
                db.execute("DELETE FROM sessions WHERE absolute<=?", (now,))
        store.health = health


def _query(store, cfg):
    now = store.now()
    # Snapshot due principals only, and leave the transaction before making any calls.
    with store.tx() as db:
        rows = db.execute(
            "SELECT id,subject,domain,checked FROM accounts a WHERE NOT blocked AND NOT closed "
            "AND (checked<=? OR uncertain) AND EXISTS "
            "(SELECT 1 FROM sessions s WHERE s.account=a.id AND s.absolute>?) ORDER BY checked",
            (now - 3600, now),
        ).fetchall()
    active = {r["id"] for r in rows}
    cfg.retry = {k: v for k, v in cfg.retry.items() if k in active}
    due = [row for row in rows if cfg.retry.get(row["id"], (0,))[0] <= now][:8]
    if not due:
        return

    def check(row):
        body = json.dumps({"subject": row["subject"], "domain": row["domain"]}, separators=(",", ":")).encode()
        stamp = str(store.now())
        headers = {"Content-Type": "application/json", "X-JWX-Timestamp": stamp,
                   "X-JWX-Signature": _signature(cfg.query_key, "query", stamp, body)}
        return _contact(cfg.query_url, headers=headers, body=body)

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(check, due))
    for row, eligible in zip(due, results):
        checked, account = store.now(), row["id"]
        with store.tx() as db:
            # A fresh login can supersede a failed probe, never a confirmed suspension.
            if eligible is False:
                event = hashlib.sha256(f"query:{account}:{checked}".encode()).hexdigest()
                if trusted_event(db, row["subject"], row["domain"], event, checked):
                    store.audit(db, account, "eligibility", "disabled")
            elif eligible is True:
                db.execute("UPDATE accounts SET checked=?,uncertain=0 WHERE id=? AND checked=? "
                           "AND NOT blocked AND NOT closed", (checked, account, row["checked"]))
            else:
                updated = db.execute("UPDATE accounts SET uncertain=1 WHERE id=? AND checked=? "
                                     "AND NOT blocked AND NOT closed", (account, row["checked"])).rowcount
                if updated:
                    delay = min(cfg.retry.get(account, (0, 5))[1] * 2, 300)
                    cfg.retry[account] = (checked + delay, delay)
                    store.audit(db, account, "eligibility", "unknown")
                    continue
            cfg.retry.pop(account, None)


def tick(store):
    """Call from one background worker every five seconds, never on the request loop."""
    cfg = store._sync
    if not cfg.probes or not cfg.lock.acquire(blocking=False):
        return
    try:
        _probe(store, cfg)
        if store.health.mode == "query":
            _query(store, cfg)
    finally:
        cfg.lock.release()
