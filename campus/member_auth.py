"""Password and guest sessions for the isolated, student-only deployment."""
import asyncio
import hashlib
import hmac
import re
import secrets
import threading

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .service import BAD, NEED_LOGIN, body, require
from .store import random_id


INVALID = "笔名或密码不正确，请重新输入。"
BUSY = "尝试次数过多，请稍后再试。"
STALE = "登录状态已变化，请刷新页面后重试。"
CAPACITY = "账号服务正在处理其他请求，请稍后重试。"
_ADMISSION = threading.BoundedSemaphore(8)
_WORKERS = threading.BoundedSemaphore(2)


def is_guest(ctx):
    return bool(ctx and ctx["subject"].startswith("guest:"))


def _derive(password, salt):
    # Keep expensive work outside SQLite transactions and off the event loop.
    # Bound concurrent memory use even when a client drops the connection.
    # Admit a short burst without letting password checks occupy the entire
    # shared thread pool. Both permits stay with the worker on disconnect.
    require(_ADMISSION.acquire(blocking=False), 429, CAPACITY)
    try:
        require(_WORKERS.acquire(timeout=2), 429, CAPACITY)
        try:
            return hashlib.scrypt(password, salt=salt, n=2**15, r=8, p=3,
                                  maxmem=64 << 20, dklen=32)
        finally:
            _WORKERS.release()
    finally:
        _ADMISSION.release()


def _schema(store):
    for path in (store.path, store.vault):
        path.chmod(0o600)
    with store.tx() as db:
        db.execute("""CREATE TABLE IF NOT EXISTS member_logins(
                    name_key TEXT PRIMARY KEY, subject TEXT UNIQUE NOT NULL,
                    salt BLOB NOT NULL, verifier BLOB NOT NULL)""")
        # All session removal paths (including Store.sweep and browser replacement)
        # run these triggers. Guest writes to the personal vault are disallowed.
        db.execute("""CREATE TRIGGER IF NOT EXISTS forget_guest AFTER DELETE ON sessions
                    WHEN EXISTS (SELECT 1 FROM accounts WHERE id=OLD.account
                                 AND domain='student' AND subject GLOB 'guest:*')
                    BEGIN
                      DELETE FROM consent WHERE account=OLD.account;
                      DELETE FROM jobs WHERE owner=OLD.account;
                      DELETE FROM accounts WHERE id=OLD.account;
                    END""")
        # Store.recheck emits school sign-out handoffs. Local devices have no IdP.
        db.execute("""CREATE TRIGGER IF NOT EXISTS forget_member_exit AFTER INSERT ON exits
                    WHEN NEW.device GLOB 'member:*'
                    BEGIN DELETE FROM exits WHERE device=NEW.device; END""")


def _close(store, db, ctx):
    from .care import forget
    forget(db, store, ctx)
    store.withdraw(db, ctx, closing=True)
    # Delete all generations in the same transaction, including pending withdrawals.
    db.execute("DELETE FROM vault.personal WHERE owner=?", (ctx["id"],))
    db.execute("DELETE FROM jobs WHERE owner=?", (ctx["id"],))
    db.execute("DELETE FROM consent WHERE account=?", (ctx["id"],))
    db.execute("DELETE FROM member_logins WHERE subject=?", (ctx["subject"],))
    db.execute("DELETE FROM accounts WHERE id=?", (ctx["id"],))


def install(app, service):
    store = service.store
    if not service.independent or store.issuer != "urn:jwx:members" or store.preview:
        raise ValueError("请为独立账号使用专用数据库。")
    if service.guest_only:
        with store.tx() as db:
            if db.execute("SELECT 1 FROM accounts WHERE subject NOT GLOB 'guest:*' LIMIT 1").fetchone():
                raise ValueError("游客入口须使用独立数据目录，不能连接已有个人账号库。")
    _schema(store)

    def checked(db, req, action):
        require(req.state.domain == "student" and not req.url.query)
        ctx = service.current(db, req)
        if action in ("close", "logout"):
            require(ctx, 401, NEED_LOGIN)
        require(service.signed(req, ctx))
        if action == "close":
            require(not is_guest(ctx), 403, "游客无需注销，请直接结束体验。")
        elif action != "logout":
            require(not ctx or is_guest(ctx), 409, "请先退出当前账号再切换。")
        return ctx

    def sign_out():
        response = JSONResponse({"ok": True, "redirect": service.origins["student"] + "/"})
        service.clear_session(response)
        return response

    def start(db, browser, subject, shared):
        token = random_id()
        flow = dict(browser=browser, domain="student", device="member:" + random_id(),
                    shared=service.cfg.managed or shared, view="home")
        claims = dict(subject=subject, eligible=True, until=0)
        try:
            store.create_session(db, flow, claims, token)
        except PermissionError:
            raise HTTPException(401, INVALID) from None
        response = JSONResponse({"ok": True})
        service.write_session(response, token)
        return response

    @app.post("/auth/logout")
    async def logout(request: Request):
        require(not await body(request), 400, BAD)
        with store.tx() as db:
            ctx = checked(db, request, "logout")
            db.execute("DELETE FROM sessions WHERE id=?", (ctx["sid"],))
            store.audit(db, ctx["id"], "logout", "ok")
        return sign_out()

    @app.post("/auth/register")
    @app.post("/auth/login")
    @app.post("/auth/guest")
    @app.post("/auth/close")
    async def authenticate(request: Request):
        action = request.url.path.rsplit("/", 1)[1]
        require(not service.guest_only or action == "guest", 403, "本入口仅提供游客体验，不开放账号登录或注册。")
        data = await body(request)
        shared = data.pop("shared", False) if action != "close" else False
        require(type(shared) is bool, 400, BAD)
        fields = {"guest": set(), "close": {"password"}}.get(action, {"username", "password"})
        require(set(data) == fields, 400, BAD)
        with store.tx() as db:
            ctx = checked(db, request, action)
        browser = service.browser(request)
        service.limit(request, None, "member-browser", 20)
        source = request.client.host if request.client else "unknown"
        require(store.rate("member-source", source, 90), 429, BUSY)
        if action == "guest":
            with store.tx() as db:
                checked(db, request, action)
                db.execute("DELETE FROM attempts WHERE browser=?", (browser,))
                return start(db, browser, "guest:" + random_id(), shared)

        password = data["password"]
        require(isinstance(password, str) and 10 <= len(password) <= 128
                and not re.search(r"[\ud800-\udfff]", password), 400,
                "密码长度须为 10–128 个字符。")
        if action == "close":
            require(store.rate("member-close", ctx["id"], 6), 429, BUSY)
        else:
            name = data["username"]
            require(isinstance(name, str) and re.fullmatch(r"[a-zA-Z0-9_-]{3,32}", name),
                    400, "笔名须为 3–32 位英文字母、数字、下划线或短横线。")
            key = store.mac("member-name", name.lower())
            require(store.rate("member-name-attempts", key, 8), 429, BUSY)

        attempt = random_id()
        with store.tx() as db:
            checked(db, request, action)
            if action == "close":
                row = db.execute("SELECT * FROM member_logins WHERE subject=?", (ctx["subject"],)).fetchone()
            else:
                row = db.execute("SELECT * FROM member_logins WHERE name_key=?", (key,)).fetchone()
            db.execute("INSERT OR REPLACE INTO attempts VALUES(?,?,?)",
                       (browser, attempt, store.now() + 60))

        # Unknown usernames do the same work as failed password checks.
        salt = row["salt"] if row and action != "register" else secrets.token_bytes(16)
        proof = await asyncio.to_thread(_derive, store.mac("member-password", password).encode(), salt)
        if action != "register":
            match = hmac.compare_digest(proof, row["verifier"] if row else bytes(32))
            require(match and row, 401, INVALID if action == "login" else "密码不正确，账号未注销。")

        with store.tx() as db:
            fresh = checked(db, request, action)
            require(db.execute("DELETE FROM attempts WHERE browser=? AND nonce=? AND expires>?",
                               (browser, attempt, store.now())).rowcount, 409, STALE)
            if action == "register":
                subject = "member:" + random_id()
                require(db.execute("""INSERT INTO member_logins VALUES(?,?,?,?)
                                   ON CONFLICT(name_key) DO NOTHING""",
                                   (key, subject, salt, proof)).rowcount,
                        409, "该笔名不可用，请更换后重试或直接登录。")
            else:
                # A concurrent closure and re-registration must never revive the old owner.
                subject = row["subject"]
                require(db.execute("SELECT * FROM member_logins WHERE subject=?", (subject,)).fetchone() == row,
                        409, STALE)
                if action == "close":
                    require(fresh["subject"] == subject, 409, STALE)
                    _close(store, db, fresh)
                    return sign_out()
            return start(db, browser, subject, shared)
