"""Shared student APIs for isolated school and independent deployments."""
from __future__ import annotations

import asyncio
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
from html import escape
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import threading
import time
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, FileResponse

import campus_resources
from model_settings import FLASH_BASE_URL, FLASH_RECIPIENT
from . import business, governance, records, review, review_api, sync
from .store import Store, random_id
from .oidc import OIDC
from .origins import canonical_origin, validate_origin

ROOT = Path(__file__).resolve().parent
SITE = ROOT / "web"
NO_ACCESS = "当前无法使用此功能，请重新确认登录状态与授权。"
NEED_LOGIN = "会话已结束，请重新登录。"
RETRY = "服务暂不可用，请稍后重试。人工求助仍然开放。"
BAD = "请检查输入后再试。"
SID = {"student": "__Host-jwx-student", "admin": "__Host-jwx-admin"}


def require(condition, code=403, message=NO_ACCESS):
    if not condition:
        raise HTTPException(code, message)


def fail(code, message):
    return JSONResponse({"error": message, "detail": message}, status_code=code)


def cookie(resp, name, value, seconds=None):
    resp.set_cookie(name, value, path="/", max_age=seconds, secure=True, httponly=True, samesite="lax")


def same(a, b):
    return isinstance(a, str) and a.isascii() and hmac.compare_digest(a, b)


def source_ok(req, expected):
    origin = req.headers.get("origin")
    if origin is not None:
        return len(req.headers.getlist("origin")) == 1 and same(origin, expected)
    if len(req.headers.getlist("referer")) != 1:
        return False
    try:
        uri = urlsplit(req.headers["referer"])
        return same(uri.scheme + "://" + uri.netloc, expected)
    except ValueError:
        return False


def unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError
    return obj


async def body(req, limit=4096):
    require(req.headers.get("content-type", "").split(";")[0].strip() == "application/json", 400, BAD)
    buf = bytearray()
    async for part in req.stream():
        buf.extend(part)
        require(len(buf) <= limit, 413, "请求过大。")
    try:
        data = json.loads(buf.decode(), object_pairs_hook=unique)
        require(isinstance(data, dict), 400, BAD)
        return data
    except (ValueError, RecursionError):
        raise HTTPException(400, BAD) from None


@dataclass(frozen=True)
class Settings:
    origins: dict
    guide: str
    core_version: str = "校园核心服务 1.0"
    model_version: str = "远程模型 1.0"
    managed: bool = False
    confirmed_slo: bool = False
    independent: bool = False
    guest_only: bool = False
    account_origin: str = ""

    @classmethod
    def local(cls, port=8780):
        origins = {key: f"http://{host}:{port}" for key, host in
                   (("student", "localhost"), ("admin", "admin.localhost"), ("login", "127.0.0.1"))}
        return cls(origins, f"http://guide.localhost:{port}/")

    @classmethod
    def school(cls):
        origins = {key: os.environ["JWX_" + key.upper() + "_ORIGIN"].rstrip("/")
                   for key in ("student", "admin", "login")}
        guide = os.environ["JWX_GUIDE_URL"]
        hosts = set()
        for target in [*origins.values(), guide]:
            url = urlsplit(target)
            if (not re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?", url.scheme + "://" + url.netloc)
                    or url.hostname in hosts or not url.hostname or "?" in target or "#" in target
                    or "\\" in target or (target in origins.values() and url.path)):
                raise ValueError("需配置独立的学生域、管理域、登录域与公开指南 HTTPS 地址。")
            hosts.add(url.hostname)
        return cls(origins, guide, os.environ["JWX_CORE_VERSION"], os.environ["JWX_MODEL_VERSION"],
                   os.getenv("JWX_SHARED_TERMINAL") == "1", os.getenv("JWX_CONFIRMED_SLO") == "1")


class Campus:
    def __init__(self, settings, store, provider):
        self.cfg, self.store, self.provider = settings, store, provider
        self.origins = settings.origins
        self.preview = store.preview
        self.independent = settings.independent
        self.guest_only = settings.guest_only
        if settings.account_origin and (not self.guest_only or
                validate_origin(settings.account_origin).scheme != "https"):
            raise ValueError("游客页只能跳转至已配置的 HTTPS 账号入口。")
        if self.guest_only and not self.independent:
            raise ValueError("游客试用入口须使用独立服务。")
        self.insecure_local = False
        self.browser_cookie = "__Host-jwx-browser"
        if self.independent:
            from .member_auth import is_guest
            self._model_calls = deque()
            self._model_lock = threading.Lock()
            if self.preview or provider or set(self.origins) != {"student"}:
                raise ValueError("独立账号和校园认证不能混用。")
            self.is_guest = is_guest
            self.insecure_local = validate_origin(self.origins["student"], campus_guest=self.guest_only).scheme == "http"
            self.browser_cookie = ("jwx-campus-guest-browser" if self.guest_only else "jwx-dev-browser") if self.insecure_local else "__Host-jwx-member-browser"
        elif not self.preview:
            login = self.origins["login"]
            if (not provider or provider.redirect_uri != login + "/auth/callback"
                    or (provider.end_session_endpoint and provider.post_logout_redirect_uri != login + "/auth/signed-out")
                    or not settings.core_version.strip() or not settings.model_version.strip()):
                raise RuntimeError("请核对认证回调及协议版本。")

    def browser(self, req):
        return self.store.mac("browser-" + req.state.domain, req.state.browser)

    def sid(self, req):
        name = self.session_name() if self.independent else SID[req.state.domain]
        return self.store.mac("session", req.cookies.get(name, ""))

    def session_name(self):
        if self.independent:
            if self.guest_only and self.insecure_local:
                return "jwx-campus-guest-session"
            return "jwx-dev-session" if self.insecure_local else "__Host-jwx-member"
        return SID["student"]

    def write_session(self, response, token):
        response.set_cookie(self.session_name(), token, path="/", secure=not self.insecure_local,
                            httponly=True, samesite="lax")

    def clear_session(self, response):
        response.delete_cookie(self.session_name(), path="/", secure=not self.insecure_local,
                               httponly=True, samesite="lax")

    def current(self, db, req):
        ctx = self.store.session(db, self.sid(req), req.state.domain)
        if ctx and ctx["browser"] == self.browser(req):
            if self.guest_only and not self.is_guest(ctx):
                return None
            return ctx
        return None

    def binding(self, ctx):
        return self.store.mac("view", [ctx["sid"], ctx["epoch"], self.cfg.core_version, self.cfg.model_version])

    def csrf(self, req, ctx):
        return self.store.mac("csrf", [self.browser(req), self.binding(ctx) if ctx else "guest"])

    def signed(self, req, ctx):
        return (source_ok(req, self.origins[req.state.domain])
                and len(req.headers.getlist("x-csrf-token")) == 1
                and same(req.headers.get("x-csrf-token"), self.csrf(req, ctx)))

    def allowed(self, ctx, model=False):
        return (ctx["domain"] == "student" and ctx["core"] == self.cfg.core_version and
                (not model or ctx["model"] == self.cfg.model_version))

    def enabled(self):
        return not self.preview and business.model_enabled()

    def reserve_model(self):
        """One serving process shares the school's 20 requests/minute across all accounts."""
        if not self.independent:
            return
        with self._model_lock:
            now = time.monotonic()
            while self._model_calls and self._model_calls[0] <= now - 60:
                self._model_calls.popleft()
            require(len(self._model_calls) < 20, 429, "模型请求较多，请稍后重试。")
            self._model_calls.append(now)

    def limit(self, req, ctx, bucket="api", count=120):
        if getattr(req.state, "limited", False):
            return
        req.state.limited = True
        key = ctx["id"] if ctx else self.browser(req)
        require(self.store.rate(bucket, key, count), 429, "操作过于频繁，请稍后再试。")

    def access(self, req, *, model=False):
        require(req.state.domain == "student")
        with self.store.tx() as db:
            ctx = self.current(db, req)
        require(ctx, 401, NEED_LOGIN)
        require(same(req.headers.get("x-workspace"), self.binding(ctx)))
        if req.method != "GET":
            require(self.signed(req, ctx))
        require(self.allowed(ctx))
        if self.independent and self.is_guest(ctx):
            require(not req.url.path.startswith("/api/review/") and
                    not (req.url.path == "/api/records" and req.method != "GET"),
                    403, "游客记录仅在本页暂存，不能写入账号档案。")
        if model:
            require(self.allowed(ctx, True), 403, "远程对话已关闭，可在账号与隐私中重新开启。")
        chat = req.url.path.startswith("/api/chat") or req.url.path in (
            "/api/review/generate", "/api/guest-review/generate", "/api/reflection", "/api/title", "/api/daily")
        self.limit(req, ctx, "chat" if chat else "api", 20 if chat else 120)
        if model and self.independent and self.enabled():
            self.reserve_model()
        def guard():
            with self.store.tx() as db:
                fresh = self.store.session(db, ctx["sid"], "student")
                return bool(fresh and self.allowed(fresh, model) and self.binding(fresh) == self.binding(ctx))
        return guard

    def install(self, app):
        from .auth import install_auth
        store = self.store
        app.state.preview = self.preview
        app.state.independent = self.independent
        app.state.store = store
        if self.independent:
            from . import member_auth, care_api
            member_auth.install(app, self)
            care_api.install(app, self, body)
        else:
            sync.install(app, store)
            install_auth(app, self)
        business.install(app, self.access)
        review_api.install(app, self, body)

        @app.exception_handler(HTTPException)
        async def denied(req, error):
            return fail(error.status_code, error.detail)

        @app.middleware("http")
        async def perimeter(req, call_next):
            origin = req.url.scheme + "://" + req.headers.get("host", "").lower()
            domain = next((k for k, v in self.origins.items() if v == origin), "")
            path = req.url.path
            req.state.domain = domain
            req.state.nonce = random_id()
            common = path in {"/", "/account", "/api/session", "/api/status", "/api/renew"}
            entry = (path in {"/auth/register", "/auth/login", "/auth/guest", "/auth/logout", "/auth/close"}
                     if self.independent else path in {"/auth/start", "/auth/logout", "/auth/finish", "/auth/close"})
            assets = path.startswith("/assets/")
            req.state.browser = req.cookies.get(self.browser_cookie, "")
            missing = not re.fullmatch(r"[A-Za-z0-9_-]{43}", req.state.browser)
            if missing:
                req.state.browser = random_id()
            try:
                if not domain or len(req.headers.getlist("host")) != 1:
                    response = fail(400, BAD)
                elif domain == "login" and path == "/" and req.method == "GET":
                    response = RedirectResponse(self.origins["student"] + "/", 303)
                elif ((domain == "login" and (not path.startswith("/auth/") or entry))
                      or (domain != "login" and path.startswith("/auth/") and not entry)
                      or (not (common or entry or assets or domain == "login") and
                          ((domain == "admin") != (path.startswith("/api/admin/") or path == "/console")))):
                    response = fail(404, "页面不存在。")
                else:
                    response = await call_next(req)
                    if missing and domain != "login" and path in ("/", "/account", "/api/session"):
                        response.set_cookie(self.browser_cookie, req.state.browser, max_age=31536000,
                                            path="/", secure=not self.insecure_local, httponly=True, samesite="lax")
                if (domain in SID and response.status_code in (401,403,429)
                        and not path.startswith("/assets/")):
                    with store.tx() as db:
                        ctx = self.current(db, req)
                        store.audit(db, ctx["id"] if ctx else "guest", "access", str(response.status_code))
            except Exception:
                # Never forward callback URLs, model payloads or raw database exceptions to an error sink.
                response = fail(503, RETRY)
            if (not self.independent and domain and path.startswith("/auth/") and response.status_code >= 400
                    and "text/html" in req.headers.get("accept","")):
                home = self.origins["admin" if domain == "admin" else "student"]
                reason = {503:RETRY,429:"操作过于频繁，请稍后再试。"}.get(
                    response.status_code,"链接可能已失效或被使用过。请回到登录页重新操作。")
                response = HTMLResponse(f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
                    <meta name="viewport" content="width=device-width,initial-scale=1">
                    <title>交我心 · 认证未完成</title><main><h1 role="alert">本次认证未完成</h1>
                    <p>{reason}</p>
                    <p><a href="{escape(home)}/#help">人工求助方式</a>&emsp;
                    <a href="{escape(home)}/">返回登录页</a>&emsp;
                    <a href="{escape(self.cfg.guide)}" rel="noreferrer noopener" target="_blank">公开指南</a></p>
                    </main></html>""", status_code=response.status_code)
            form_hosts = " ".join(self.origins.values()) if domain == "login" else ""
            response.headers.update({
                "Cache-Control": "private, no-store, max-age=0",
                "Referrer-Policy": "strict-origin" if domain=="login" else "no-referrer",
                "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
                "Content-Security-Policy": ("default-src 'self'; object-src 'none'; base-uri 'none'; "
                    "frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                    "media-src 'self' blob:; form-action 'self' " + form_hosts + "; script-src 'self' 'nonce-" + req.state.nonce + "'")
            })
            return response

        @app.get("/")
        @app.get("/account")
        @app.get("/console")
        @app.get("/space")
        def shell(request: Request):
            page = request.url.path
            if page in ("/console", "/space"):
                with store.tx() as db:
                    ctx = self.current(db, request)
                if not ctx:
                    return RedirectResponse("/", 303)
                if page == "/space":
                    if not self.allowed(ctx):
                        return RedirectResponse("/account", 303)
                    source = (ROOT.parent / "心理中心智能体交互原型.html").read_text(encoding="utf-8")
                    if source.count("<script>") != 1 or source.count("</script>") != 1:
                        raise RuntimeError
                    assets = ""
                    if self.independent:
                        assets = ('<link rel="stylesheet" href="/assets/studio.css"><link rel="stylesheet" href="/assets/care.css">' +
                                  "".join(f'<script defer src="/assets/{name}.js"></script>'
                                          for name in ("device", "reading", "wellbeing", "care", "studio")))
                    bootstrap = (assets + '<link rel="stylesheet" href="/assets/space.css">'
                                 '<link rel="stylesheet" href="/assets/review.css">'
                                 f'<script nonce="{request.state.nonce}">function boot(localStorage,sessionStorage,fetch,campus){{\n')
                    return HTMLResponse(source.replace(
                        "</script>", '\n}</script><script defer src="/assets/review.js"></script>'
                        '<script defer src="/assets/space.js"></script>').replace("<script>", bootstrap))
            name = "console" if page == "/console" else "gate"
            return HTMLResponse(f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
              <meta name="viewport" content="width=device-width,initial-scale=1">
              <title>交我心 · 校园版</title><link rel="stylesheet" href="/assets/{name}.css">
              <main id="{name}" data-help="{escape(business.hotline_url())}"></main><dialog id="confirm"></dialog>
              <script defer src="/assets/{name}.js"></script></html>""")

        @app.get("/assets/{name}")
        def asset(name: str):
            require(not self.independent or not name.startswith("console."), 404, "文件不存在。")
            names = {n + suffix for n in ("console", "gate", "space", "review", "studio", "care")
                     for suffix in (".js", ".css")}
            require(name in names | {"reading.js", "wellbeing.js", "device.js", "lake.mp3", "lake.svg", "evening.svg"}, 404, "文件不存在。")
            return FileResponse(SITE / name)

        @app.get("/api/status")
        def status(request: Request):
            with store.tx() as db:
                ctx = self.current(db, request)
            ready = bool(ctx and self.allowed(ctx, True) and self.enabled())
            return {"configured": ready, "offline": not ready, "hotline_url": business.hotline_url(),
                    "resources": campus_resources.CATALOG}

        @app.get("/api/session")
        def session(request: Request):
            now = store.now()
            receipts = request.query_params.getlist("receipt")
            flag = store.consume("notice-" + self.browser(request),receipts[0]) if len(receipts)==1 else ""
            with store.tx() as db:
                ctx = self.current(db, request)
                notice = db.execute("SELECT value FROM config WHERE name='notice'").fetchone()
                messages = {"error": "本次学校认证未完成。请重新登录，资格异常可联系学校核验。",
                            "cancel": "已取消认证。", "closed": "已注销本应用账号，校方账号不受影响。",
                            "not_closed": "本次注销未完成，原账号和已存记录未更改。",
                            "out": "已退出交我心。学校统一认证退出尚未确认，下次登录需要重新验证。",
                            "done": "已退出交我心与学校统一认证。", "expired": NEED_LOGIN}
                if ctx and flag != "not_closed":
                    flag = ""
                result = dict(domain=request.state.domain, preview=self.preview, csrf=self.csrf(request, ctx),
                              loginOrigin=self.origins["student" if self.independent else "login"],
                              guide=self.cfg.guide, hotline=business.hotline_url(),
                              authenticated=bool(ctx), now=now, shared=self.cfg.managed,
                              notice=messages.get(flag, notice[0] if notice else ""), logoutUrl="")
                if self.independent:
                    if self.cfg.account_origin:
                        result["accountOrigin"] = self.cfg.account_origin
                    result.update(independent=True, guest=self.is_guest(ctx), guestOnly=self.guest_only, modelAvailable=self.enabled(),
                                  modelRecipient=FLASH_RECIPIENT if business.model.MODEL_CONFIG["base_url"] == FLASH_BASE_URL else "交大「致远一号」",
                                  version=self.cfg.core_version, modelVersion=self.cfg.model_version)
                if not ctx:
                    if not self.independent and flag in ("out", "closed"):
                        result["logoutUrl"] = self.origins["login"] + "/auth/school-logout"
                    return result
                core = self.allowed(ctx)
                if self.independent and core:
                    from .care import role
                    result["careRole"] = role(db, ctx)[0]
                if self.independent and core and not ctx["shared"] and not self.guest_only:
                    owner = self.browser(request) if self.is_guest(ctx) else [ctx["id"], ctx["generation"]]
                    result["deviceKey"] = store.mac("local-v2", [owner, self.is_guest(ctx)])
                model = self.allowed(ctx, True)
                result.update(shared=bool(ctx["shared"]), binding=self.binding(ctx), core=core, model=model,
                              directoryAvailable=self.preview or os.getenv("JWX_CAMPUS_DIRECTORY") == "approved",
                              hasCoreConsent=bool(ctx["core"]),
                              modelAvailable=self.enabled(),
                              reviewAvailable=model and review_api.enabled(self),
                              guides=model and self.enabled() and os.getenv("JWX_CAMPUS_AI_GUIDES")=="1",
                              version=self.cfg.core_version, modelVersion=self.cfg.model_version,
                              role=ctx["role"], expires=min(ctx["idle"],ctx["absolute"]), idle=ctx["idle"],
                              absolute=ctx["absolute"], warning=ctx["warning"], withdrawn=bool(ctx["withdrawn"]),
                              declined=False, view=ctx["view"], jobs=[], revision=0)
                if ctx["role"]:
                    result["actor"] = ctx["subject"]
                else:
                    result["jobs"] = [dict(r) for r in db.execute(
                        """SELECT CASE WHEN status!='done' AND hold_until>? THEN 'held' ELSE status END status,
                           created,reason,hold_until,review FROM jobs WHERE owner=?
                           ORDER BY (status='done'),generation DESC LIMIT 20""", (now,ctx["id"]))]
                    if core:
                        result["revision"] = store.revision(db, ctx)
                return result

        @app.get("/api/records")
        @app.post("/api/records")
        async def personal(request: Request):
            write = request.method == "POST"
            data = await body(request, 5*1024*1024) if write else None
            self.access(request)
            if write:
                require(set(data) == {"data","revision"} and type(data["revision"]) is int, 400, BAD)
                try:
                    records.validate(data["data"])
                except (TypeError, ValueError, RecursionError):
                    raise HTTPException(400, "记录格式无效，未覆盖原记录。") from None
            with store.tx() as db:
                ctx = self.current(db, request)
                require(ctx and self.allowed(ctx) and same(request.headers.get("x-workspace"), self.binding(ctx)))
                snapshot = store.get_records(db, ctx)
                if not write:
                    return review.public_snapshot(snapshot)
                saved = review.carry_reviews(snapshot["data"], data["data"])
                require(store.put_records(db, ctx, data["revision"], data["data"]), 409,
                        "记录已在其他页面更改，请重新加载。")
                result = {"revision":data["revision"]+1}
                if review.KEY in snapshot["data"]:
                    result["reviews"] = saved
                return result

        @app.post("/api/consent")
        @app.post("/api/model")
        @app.post("/api/withdraw")
        @app.post("/api/review")
        @app.post("/api/renew")
        async def choices(request: Request):
            data = await body(request)
            path = request.url.path
            response = JSONResponse({"ok":True})
            with store.tx() as db:
                ctx = self.current(db, request)
            require(ctx, 401, NEED_LOGIN)
            self.limit(request, ctx, "account", 30)
            with store.tx() as db:
                ctx = self.current(db, request)
                require(ctx, 401, NEED_LOGIN)
                require(self.signed(request, ctx))
                account = ctx["id"]
                now = store.now()
                if path == "/api/renew":
                    require(not data, 400, BAD)
                    require(not ctx["uncertain"] and ctx["absolute"]-now > 300
                            and (not ctx["warning"] or ctx["warning"]-now > 300))
                    duration = 900 if ctx["shared"] or ctx["role"] else 1800
                    db.execute("UPDATE sessions SET idle=? WHERE id=?", (now + duration, ctx["sid"]))
                elif path == "/api/withdraw":
                    require(data == {"confirm":True} and data["confirm"] is True)
                    store.withdraw(db, ctx)
                elif path == "/api/review":
                    require(not data, 400, BAD)
                    db.execute("UPDATE jobs SET review=1 WHERE owner=? AND status!='done'", (account,))
                else:
                    if path == "/api/consent":
                        require(set(data)=={"core","model","version","modelVersion"} and data["core"] is True
                                and data["version"]==self.cfg.core_version and data["modelVersion"]==self.cfg.model_version)
                        enabled = data["model"]
                        db.execute("INSERT INTO consent VALUES(?,?,?,?,?)",
                                   (account, "core", self.cfg.core_version, 1, now))
                        db.execute("UPDATE accounts SET withdrawn=0,core=? WHERE id=?", (self.cfg.core_version,account))
                    else:
                        require(self.allowed(ctx) and set(data)=={"enabled","version"} and data["version"]==self.cfg.model_version)
                        enabled = data["enabled"]
                    require(type(enabled) is bool and (not enabled or self.enabled() or self.preview))
                    version = self.cfg.model_version
                    db.execute("INSERT INTO consent VALUES(?,?,?,?,?)", (account, "model", version, int(enabled), now))
                    db.execute("UPDATE accounts SET model=?,epoch=epoch+1 WHERE id=?", (version if enabled else "",account))
                    # Replace the pre-consent ID. Already-open views are fenced by epoch across devices.
                    if path == "/api/consent" or enabled:
                        token = random_id()
                        db.execute("UPDATE sessions SET id=? WHERE id=?", (store.mac("session",token),ctx["sid"]))
                        self.write_session(response,token)
                store.audit(db, account, path.split("/")[-1], "ok")
            return response

        if not self.independent:
            self.admin_routes(app)

    def admin_routes(self, app):
        store = self.store

        @app.get("/api/admin/status")
        @app.post("/api/admin/action")
        @app.post("/api/admin/settings")
        @app.post("/api/admin/audit")
        async def manage(request: Request):
            path = request.url.path.rsplit("/", 1)[-1]
            data = await body(request) if request.method == "POST" else {}
            with store.tx() as db:
                ctx = self.current(db, request)
            require(ctx, 401, NEED_LOGIN)
            self.limit(request, ctx, "admin", 60)
            with store.tx() as db:
                ctx = self.current(db, request)
                require(ctx and ctx["role"])
                require(request.method == "GET" or self.signed(request, ctx))
                actor = ctx["subject"]
                ticket, event = "", path
                try:
                    if path == "action":
                        require(isinstance(data.get("data"),dict) and isinstance(data.get("action"),str), 400, BAD)
                        result = governance.act(db, actor, data["action"], data["data"], store.now())
                        ticket, event = data["data"]["ticket"], data["action"]
                    elif path == "audit":
                        require(ctx["role"] == "audit" and set(data) <= {"ticket"})
                        if "ticket" in data:
                            ticket = data["ticket"]
                            governance.consume_export(db, actor, ticket, store.now())
                            event = "export"
                        result = {"events": store.log(db)}
                    else:
                        require(ctx["role"] == "ops")
                        if path == "settings":
                            note = data.get("notice")
                            require(isinstance(note, str) and len(note)<=120, 400, BAD)
                            db.execute("INSERT OR REPLACE INTO config VALUES('notice',?)",(note.strip(),))
                        row = db.execute("SELECT value FROM config WHERE name='notice'").fetchone()
                        result = {"model":self.enabled(), "directory": "synthetic" if self.preview else
                                  os.getenv("JWX_CAMPUS_DIRECTORY", "off"), "sync":store.health.mode,
                                  "notice":row[0] if row else ""}
                    store.audit(db, ctx["id"], event, "ok", ticket)
                    return result
                except (TypeError, PermissionError):
                    raise HTTPException(403, NO_ACCESS) from None


def create_app(settings, store, provider=None):
    service = Campus(settings, store, provider)

    async def periodic(work):
        while True:
            try:
                await asyncio.to_thread(work)
            except Exception:
                # Do not include third-party error messages, request URLs or record contents.
                print("校园服务后台任务失败，将重试。", flush=True)
            await asyncio.sleep(5)

    @asynccontextmanager
    async def lifespan(app):
        jobs = [store.sweep]
        if not service.independent:
            jobs.append(lambda:sync.tick(store))
        tasks = [asyncio.create_task(periodic(task)) for task in jobs]
        try:
            yield
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan,
                  redirect_slashes=False)
    service.install(app)
    return app


def member_app(origin, store, *, guest_only=False, account_origin=None):
    if store.issuer != "urn:jwx:members":
        raise ValueError("请为交我心独立账号使用专用数据库。")
    # Consent and workspace bindings for the school model must not authorize a new recipient.
    model_version = ("DeepSeek Flash 1.0" if business.model.MODEL_CONFIG["base_url"] == FLASH_BASE_URL
                     else "校内模型服务 1.0")
    settings = Settings({"student": canonical_origin(origin, campus_guest=guest_only)}, "",
                        "交我心独立服务 2.0", model_version, independent=True, guest_only=guest_only,
                        account_origin=canonical_origin(account_origin.rstrip("/")) if account_origin else "")
    return create_app(settings, store)


def production():
    # No simulated login or default secret when school authentication is unavailable.
    provider = OIDC.from_env()
    settings = Settings.school()
    store = Store(os.environ["JWX_DATA_DIR"], bytes.fromhex(os.environ["JWX_MASTER_KEY"]), provider.issuer)
    return create_app(settings, store, provider)
