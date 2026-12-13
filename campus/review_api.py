"""Single-use review confirmation and explicit, revision-checked saves."""
import asyncio
import hmac
import json
import os
import re
import secrets
import threading
from urllib.parse import urlsplit

from fastapi import HTTPException, Request

from jiaowoxin_workflow import run_review_workflow
from . import business, review

STALE = "记录、授权或预览已变化，请重新核对本次内容。"
INVALID = "请选择有效的档案片段。最多选择 40 项，文字共 8000 字。"


def require(value, status=400, message=INVALID):
    if not value:
        raise HTTPException(status, message)


def digest(store, purpose, value):
    try:
        canonical = json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)
        return store.mac(purpose, canonical)
    except (ValueError, TypeError, RecursionError):
        raise HTTPException(400, INVALID) from None


def enabled(service):
    return not service.preview and os.getenv("JWX_CAMPUS_REVIEW") == "1" and service.enabled()


def delivery(service, ctx, plan):
    # An existing chat consent alone cannot opt the deployment into archive transfers.
    if not plan["refs"]:
        return "local", "仅本人查看，不向模型发送"
    if service.preview:
        return "example", "本机示例回顾，不连接远程模型"
    if service.allowed(ctx, True) and enabled(service):
        config = business.model.MODEL_CONFIG
        return "remote", f"{urlsplit(config['base_url']).hostname} · {config['model']}"
    return "local", "远程回顾未开启，仅整理已选原文和统计"


def prepared(service, ctx, snapshot, selection):
    try:
        plan = review.prepare(snapshot["data"], selection, service.store.now(),
                              check_directory=service.allowed(ctx, True) and enabled(service))
    except (KeyError, ValueError, TypeError, OverflowError, OSError):
        raise HTTPException(400, INVALID) from None
    mode, recipient = delivery(service, ctx, plan)
    # Bind not only the selection, but also the exact post-redaction payload and destination.
    target = business.model.MODEL_CONFIG if mode == "remote" else None
    fingerprint = digest(service.store, "review-manifest", [
        service.binding(ctx), snapshot["revision"], selection, plan, mode, recipient, target])
    return plan, mode, recipient, fingerprint


def draft_response(service, binding, revision, plan, mode, paragraphs=()):
    draft = review.assemble(plan, mode, paragraphs)
    draft.update(revision=revision, requestId=secrets.token_hex(16))
    return dict(draft=draft, proof=digest(service.store, "review-save", [binding, draft]))


def final_parts(draft, changes):
    """The draft is authenticated; the only client changes are edits or deletions."""
    require(type(changes) is dict and set(changes) <= {str(i) for i in range(len(draft["parts"]))})
    parts = []
    for i, original in enumerate(draft["parts"]):
        if str(i) not in changes:
            parts.append(original)
            continue
        text = changes[str(i)]
        if text is None:
            continue
        require(original["kind"] != "assessment" and isinstance(text, str) and 0 < len(text.strip()) <= 600
                and "\x00" not in text and not re.search(r"[\ud800-\udfff]", text))
        parts.append(dict(original, text=text.strip(), edited=True))
    require(parts)
    return parts


async def generate(service, request, guard, plan, mode):
    stopped = threading.Event()
    loop = asyncio.get_running_loop()
    config = dict(business.model.MODEL_CONFIG) if mode == "remote" else None

    def active():
        return not stopped.is_set() and guard() and (
            mode == "example" or (enabled(service) and config == business.model.MODEL_CONFIG))

    def read():
        if not active():
            raise ValueError()
        return review.model_payload(plan, config["model"]) if config else None

    called = threading.Event()

    def send(payload):
        if called.is_set() or not active():
            raise ValueError()
        called.set()
        if not config:
            return review.example(plan)
        return business._transport(loop, active)(config, payload, timeout=min(business.model.MODEL_TIMEOUT, 60))

    def validate(raw):
        if not active():
            raise ValueError()
        return review.validate_output(raw, plan)

    task = asyncio.create_task(asyncio.to_thread(run_review_workflow, read, send, validate))
    try:
        while not task.done():
            if await request.is_disconnected() or not active():
                raise HTTPException(409, STALE)
            await asyncio.wait([task], timeout=.2)
        require(active(), 409, STALE)
        try:
            parts = task.result()
        except Exception:
            return "fallback", []
        return mode, parts
    finally:
        stopped.set()
        if not task.done():
            task.cancel()  # _transport closes its socket on the next guard check.
        elif not task.cancelled():
            task.exception()  # Also consume errors that raced with a disconnect.


def install(app, service, body):
    store = service.store

    def owner(db, request):
        ctx = service.current(db, request)
        require(ctx and service.allowed(ctx) and request.headers.get("x-workspace") == service.binding(ctx)
                and service.signed(request, ctx), 403, business.ENDED)
        return ctx

    @app.post("/api/guest-review/generate")
    async def guest_generate(request: Request):
        # Guest references, scores, statistics and drafts never leave the page.
        # This route accepts only the excerpts explicitly confirmed in the UI.
        require(service.independent and enabled(service), 403, business.ENDED)
        with store.tx() as db:
            ctx = owner(db, request)
            require(service.is_guest(ctx) and service.allowed(ctx, True), 403, business.ENDED)
        data = await body(request, 64 * 1024)
        require(set(data) == {"confirmed", "suggest", "pieces"} and data["confirmed"] is True
                and type(data["suggest"]) is bool and type(data["pieces"]) is list
                and 1 <= len(data["pieces"]) <= review.MAX_ITEMS)
        guard = service.access(request, model=True)
        names = sorted({c["name"] for c in business.school.catalog()["counselors"] if c["name"]},
                       key=len, reverse=True)
        materials, refs, count = [], {}, 0
        for index, piece in enumerate(data["pieces"]):
            require(type(piece) is dict and set(piece) == {"kind", "text"}
                    and type(piece["kind"]) is str and piece["kind"] in review.KINDS
                    and type(piece["text"]) is str and piece["text"].strip()
                    and not re.search(r"[\x00\ud800-\udfff]", piece["text"]))
            count += len(piece["text"])
            require(count <= review.MAX_CHARS)
            _, prefix, label = review.KINDS[piece["kind"]]
            token = prefix + str(index + 1)
            refs[token] = index
            materials.append(dict(ref=token, label=label, text=review.redact(piece["text"], names)))
        plan = dict(materials=materials, refs=refs, single=True, suggest=data["suggest"])
        mode, parts = await generate(service, request, guard, plan, "remote")
        require(guard(), 409, STALE)
        return dict(mode=mode, parts=parts)

    @app.post("/api/review/preview")
    async def preview(request: Request):
        service.access(request)
        data = await body(request, 128 * 1024)
        require(set(data) == {"selection", "revision"} and type(data["revision"]) is int)
        with store.tx() as db:
            ctx = owner(db, request)
            snapshot = store.get_records(db, ctx)
            require(snapshot["revision"] == data["revision"], 409, STALE)
            binding = service.binding(ctx)
            plan, mode, recipient, fingerprint = prepared(service, ctx, snapshot, data["selection"])
            if mode == "local":
                return dict(mode=mode, recipient=recipient,
                            **draft_response(service, binding, snapshot["revision"], plan, mode))
            # flow.payload is outside the encrypted vault. Store only a keyed digest.
            ticket = store.issue(db, "review-" + binding, fingerprint, seconds=300)
            return dict(mode=mode, recipient=recipient, ticket=ticket, start=plan["start"], end=plan["end"],
                        materials=plan["materials"], localParts=plan["parts"], suggest=plan["suggest"])

    @app.post("/api/review/generate")
    async def confirm(request: Request):
        service.access(request)
        data = await body(request, 128 * 1024)
        require(set(data) == {"selection", "ticket"})
        binding = request.headers["x-workspace"]
        fingerprint = store.consume("review-" + binding, data["ticket"])
        require(fingerprint, 409, STALE)
        with store.tx() as db:
            ctx = owner(db, request)
            snapshot = store.get_records(db, ctx)
            revision = snapshot["revision"]
            plan, mode, _, expected = prepared(service, ctx, snapshot, data["selection"])
            require(mode in ("example", "remote") and hmac.compare_digest(expected, fingerprint), 409, STALE)

        def guard():
            with store.tx() as db:
                current = service.current(db, request)
                return (current and service.allowed(current, mode == "remote")
                        and service.binding(current) == binding and store.revision(db, current) == revision)

        if mode == "remote":
            service.reserve_model()
        outcome, parts = await generate(service, request, guard, plan, mode)
        require(guard(), 409, STALE)
        return draft_response(service, binding, revision, plan, outcome, parts)

    @app.post("/api/review/save")
    async def save(request: Request):
        service.access(request)
        data = await body(request, 1024 * 1024)
        require(set(data) == {"draft", "proof", "changes"} and type(data["draft"]) is dict)
        draft, proof = data["draft"], data["proof"]
        with store.tx() as db:
            ctx = owner(db, request)
            expected = digest(store, "review-save", [service.binding(ctx), draft])
            require(isinstance(proof, str) and proof.isascii() and hmac.compare_digest(proof, expected), 409, STALE)
            snapshot = store.get_records(db, ctx)
            saved = snapshot["data"].get(review.KEY, [])
            uid = draft["requestId"]
            if any(r["uid"] == uid for r in saved):
                return dict(revision=snapshot["revision"], reviews=saved, uid=uid)
            require(snapshot["revision"] == draft["revision"], 409, STALE)
            entry = {key: draft[key] for key in ("start", "end", "zone", "mode")}
            entry.update(uid=uid, savedAt=store.now()*1000, parts=final_parts(draft, data["changes"]))
            saved.insert(0, entry)
            require(len(json.dumps(saved, ensure_ascii=False).encode()) <= 4*1024*1024,
                    413, "回顾空间已满，请先删除不需要的回顾。")
            snapshot["data"][review.KEY] = saved
            require(store.put_records(db, ctx, snapshot["revision"], snapshot["data"]), 409, STALE)
            return dict(revision=snapshot["revision"]+1, reviews=saved, uid=uid)

    @app.post("/api/review/delete")
    async def delete(request: Request):
        service.access(request)
        data = await body(request)
        require(set(data) == {"uid", "revision"} and type(data["revision"]) is int and type(data["uid"]) is str)
        with store.tx() as db:
            ctx = owner(db, request)
            snapshot = store.get_records(db, ctx)
            require(snapshot["revision"] == data["revision"], 409, STALE)
            old = snapshot["data"].pop(review.KEY, [])
            saved = [r for r in old if r["uid"] != data["uid"]]
            require(len(saved) < len(old), 409, STALE)
            if saved:
                snapshot["data"][review.KEY] = saved
            require(store.put_records(db, ctx, snapshot["revision"], snapshot["data"]), 409, STALE)
            return dict(revision=snapshot["revision"]+1, reviews=saved)
