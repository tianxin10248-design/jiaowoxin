"""Single-use handoffs between the student/admin sites, login authority and IdP."""
from html import escape
from urllib.parse import parse_qs, urlencode
import re

from fastapi import Request, HTTPException
from fastapi.responses import HTMLResponse, RedirectResponse, JSONResponse

from .service import SID, BAD, NO_ACCESS, NEED_LOGIN, RETRY, body, require, same, source_ok, cookie, fail
from .store import random_id

DEVICE = "__Host-jwx-device"
PENDING = "__Host-jwx-reverify"
SHARED = "__Host-jwx-shared"
LIFE = 365 * 86400
VIEWS = ("home", "mine", "myRecords", "assessment")


def query(req, name):
    params = req.query_params.getlist(name)
    return params[0] if len(params) == 1 else ""


def redirect(url, **params):
    return RedirectResponse(url + ("?" + urlencode(params) if params else ""), status_code=303)


def identity_page(state, flow):
    # Only registered in the standalone loopback rehearsal, never in production.
    people = [("student-a","体验学生甲"),("student-b","体验学生乙"),("inactive","模拟资格失效")]
    if flow["domain"] == "admin":
        people = [("security-a","安全管理员甲"),("security-b","安全管理员乙"),("ops","运维"),
                  ("audit","审计"),("no-mfa","模拟未完成多因素认证")]
    note = "本次需要重新验证身份" if flow["force"] else "请选择一个虚构身份继续"
    if flow["action"] == "close":
        note = "注销前请再次选择原身份进行验证。确认后将删除该账号的个人档案。"
    buttons = "".join(f'<button name="identity" value="{key}">{label}</button>' for key,label in people)
    return HTMLResponse(f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>交我心 · 本机身份预览</title><style>
    body{{background:#f6f7f5;color:#19332e;display:grid;place-items:center;min-height:96svh;font:16px/1.65 system-ui;margin:0}}
    main{{width:min(400px,80vw);padding:clamp(20px,4vw,38px);border-radius:24px;background:white;border:1px solid #dde5e1}}
    small{{color:#166157}}h1{{font-size:26px;margin:16px 0 6px}}p{{margin:6px auto 22px;color:#4a6059}}
    button{{display:block;width:100%;padding:12px 8px;font:inherit;border-radius:14px;border:1px solid #afc4bd;
      background:white;color:#145a52;cursor:pointer;margin:9px 0}}button:first-of-type,button:hover{{background:#165e58;color:white}}
    button:last-child{{border-color:transparent;margin-bottom:0}}button:focus-visible{{outline:3px solid #a46c11}}
    </style><main><small>交我心　/　本机预览</small><h1>模拟学校统一认证</h1>
    <p>{note}。不连接学校账号，请勿填写真实信息。</p>
    <form method="post" action="/auth/choose"><input type="hidden" name="state" value="{escape(state)}">
    {buttons}<button name="identity" value="cancel">取消并返回</button></form></main></html>""")


def install_auth(app, service):
    store, oidc = service.store, service.provider
    central = service.origins["login"]
    callback = central + "/auth/callback"
    slo_back = central + "/auth/signed-out"

    def device_key(req):
        return store.mac("device", req.cookies.get(DEVICE, ""))

    def mark(resp, purpose, device):
        cookie(resp, purpose, store.mac(purpose, device), LIFE)

    def marked(req, purpose, device):
        return same(req.cookies.get(purpose), store.mac(purpose, device))

    def back(flow, result, db=None):
        if db is None:
            with store.tx() as tx:
                return back(flow, result, tx)
        page = "/"
        if flow.get("action") == "close" and result != "closed":
            page, result = "/account", "not_closed"
        receipt = store.issue(db, "notice-" + flow["browser"], result, 90)
        return redirect(service.origins[flow["domain"]] + page, receipt=receipt)

    def latest(db, flow):
        return db.execute("SELECT 1 FROM attempts WHERE browser=? AND nonce=? AND expires>?",
                          (flow["browser"], flow["attempt"], store.now())).fetchone()

    def exit_state(db, device):
        return db.execute("SELECT * FROM exits WHERE device=?", (device,)).fetchone()

    def bound(req, flow):
        return flow and same(device_key(req), flow["device"])

    def ticket_url(db, purpose, flow, path):
        return central + path + "?t=" + store.issue(db, purpose, flow)

    def start(req, data, action):
        domain = req.state.domain
        require(domain in SID and (domain=="student" or action!="close"))
        with store.tx() as db:
            ctx = service.current(db, req)
        if action != "login":
            require(ctx, 401, NEED_LOGIN)
        require(service.signed(req, ctx))
        if action == "login":
            require(not ctx and set(data) <= {"shared","view"} and type(data.get("shared", False)) is bool, 400, BAD)
            service.limit(req, ctx, "login", 12)
        elif action == "close":
            require(data == {"confirm":True} and data["confirm"] is True)
        else:
            require(not data, 400, BAD)
        view = data.get("view", "home")
        flow = dict(action=action, domain=domain, browser=service.browser(req),
                    shared=service.cfg.managed or data.get("shared", False),
                    view=view if view in VIEWS else "home")
        with store.tx() as db:
            if ctx:
                active = service.current(db, req)
                require(active and service.signed(req, active), 401, NEED_LOGIN)
                flow.update(device=active["device"], shared=bool(active["shared"]))
            if action == "logout":
                db.execute("DELETE FROM sessions WHERE id=?", (ctx["sid"],))
                flow["exit"] = exit_state(db, ctx["device"])["nonce"]
                store.audit(db, ctx["id"], "logout", "ok")
                url = ticket_url(db,"exit",flow,"/auth/exit")
            else:
                if action == "login":
                    require(not service.current(db, req))
                flow["attempt"] = random_id()
                db.execute("INSERT OR REPLACE INTO attempts VALUES(?,?,?)",
                           (flow["browser"], flow["attempt"], store.now()+900))
                if action == "close":
                    flow.update(account=ctx["id"], closing_sid=ctx["sid"], epoch=ctx["epoch"])
                url = ticket_url(db,"begin",flow,"/auth/entry")
        result = JSONResponse({"redirect":url})
        if action == "logout":
            cookie(result, SID[domain], "", 0)
        return result

    @app.post("/auth/start")
    @app.post("/auth/close")
    @app.post("/auth/logout")
    async def action(request: Request):
        name = request.url.path.rsplit("/",1)[1]
        return start(request, await body(request), "login" if name=="start" else name)

    @app.get("/auth/entry")
    def entry(request: Request):
        flow = store.consume("begin", query(request, "t"))
        require(flow)
        raw = request.cookies.get(DEVICE,"")
        existing = bool(re.fullmatch(r"[A-Za-z0-9_-]{43}",raw))
        if not existing:
            raw = random_id()
        device = store.mac("device", raw)
        if flow["action"]=="close" and flow["device"] != device:
            return back(flow,"error")
        with store.tx() as db:
            require(latest(db, flow))
            row = db.execute("SELECT * FROM devices WHERE id=? AND expires>?",(device,store.now())).fetchone()
            shared = bool(flow["shared"] or request.cookies.get(SHARED) or (row and row["shared"]))
            pending = bool(request.cookies.get(PENDING) or (row and row["pending"]) or (existing and not row))
            flow.update(device=device, shared=shared,
                        force=bool(shared or pending or flow["action"]=="close" or flow["domain"]=="admin"))
            db.execute("""INSERT INTO devices VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                          shared=excluded.shared,pending=excluded.pending,expires=excluded.expires""",
                       (device, int(shared), int(pending), store.now()+LIFE))
            previous = exit_state(db, device)
            flow["exit"] = previous["nonce"] if previous else ""
            location = ticket_url(db,"verify",flow,"/auth/verify")
        response = redirect(location)
        cookie(response,DEVICE,raw,LIFE)
        if shared:
            mark(response, SHARED, device)
        return response

    def begin_oidc(flow, after_slo=False):
        now = store.now()
        flow.update(started=now,nonce=random_id(),verifier=random_id())
        if not service.preview and flow["force"] and not oidc.can_force:
            if after_slo:
                flow["force"] = False
                flow["after_slo"] = True
            elif service.cfg.confirmed_slo and oidc.end_session_endpoint:
                return end_school(flow, True)
            else:
                return back(flow,"error")
        with store.tx() as db:
            state = store.issue(db,"auth",flow,300)
        if service.preview:
            return identity_page(state,flow)
        try:
            url = oidc.authorize(state=state,nonce=flow["nonce"],verifier=flow["verifier"],
                                 redirect_uri=callback,force=flow["force"],domain=flow["domain"])
        except RuntimeError:
            store.consume("auth", state)
            raise HTTPException(503,RETRY) from None
        except ValueError:
            store.consume("auth", state)
            return back(flow,"error")
        return redirect(url)

    @app.get("/auth/verify")
    def verify(request: Request):
        flow = store.consume("verify",query(request,"t"))
        require(flow)
        if not bound(request,flow) or (flow["shared"] and not marked(request, SHARED, flow["device"])):
            return back(flow,"error")
        return begin_oidc(flow)

    def finish_identity(flow, claims):
        subject = store.subject(claims["sub"])
        if not store.rate("subject", subject, 20):
            return fail(429, "操作过于频繁，请稍后重试。")
        flow.pop("nonce",None)
        flow.pop("verifier",None)
        flow["claims"] = {key:claims[key] for key in ("auth_time","eligible","until","mfa","rebound")}
        flow["claims"]["subject"] = subject
        with store.tx() as db:
            require(latest(db,flow))
            device = db.execute("SELECT * FROM devices WHERE id=?", (flow["device"],)).fetchone()
            if (not device or (device["shared"] and not flow["shared"])
                    or (device["pending"] and not (flow["force"] or flow.get("after_slo")))):
                return back(flow,"error",db)
            handoff = store.issue(db,"finish",flow,45)
        result = redirect(service.origins[flow["domain"]] + "/auth/finish", t=handoff)
        if flow["force"] and claims["eligible"]:
            cookie(result,PENDING,"",0)
        if flow["shared"]:
            mark(result, SHARED, flow["device"])
        return result

    if service.preview:
        @app.post("/auth/choose")
        async def choose(request: Request):
            require(source_ok(request,central))
            require(request.headers.get("content-type","").startswith("application/x-www-form-urlencoded"))
            size = request.headers.get("content-length","")
            require(size.isdigit() and 0 < int(size) < 1024,400,BAD)
            data = parse_qs((await request.body()).decode(),max_num_fields=3)
            require(set(data)=={"state","identity"} and all(len(v)==1 for v in data.values()),400,BAD)
            flow = store.consume("auth",data["state"][0])
            require(bound(request,flow))
            choice = data["identity"][0]
            if choice=="cancel":
                return back(flow,"cancel")
            allowed = ("student-a","student-b","inactive") if flow["domain"]=="student" else (
                "security-a","security-b","audit","ops","no-mfa")
            require(choice in allowed)
            return finish_identity(flow,dict(sub="ops" if choice=="no-mfa" else choice, eligible=choice!="inactive",
                                       mfa=choice!="no-mfa",until=0,auth_time=store.now(),rebound=False))

    @app.get("/auth/callback")
    def receive(request: Request):
        require(not service.preview,404,BAD)
        flow = store.consume("auth",query(request,"state"))
        require(bound(request,flow))
        if request.query_params.get("error") or not query(request,"code"):
            return back(flow,"cancel" if query(request,"error")=="access_denied" else "error")
        try:
            claims = oidc.exchange(code=query(request,"code"), nonce=flow["nonce"], verifier=flow["verifier"],
                                   redirect_uri=callback, force=flow["force"], started=flow["started"],domain=flow["domain"])
        except RuntimeError:
            with store.tx() as db:
                store.audit(db,"guest","sso","unavailable")
            raise HTTPException(503,RETRY) from None
        except ValueError:
            with store.tx() as db:
                store.audit(db,"guest","sso","failed")
            return back(flow,"error")
        return finish_identity(flow,claims)

    @app.get("/auth/finish")
    def finish(request: Request):
        flow = store.consume("finish",query(request,"t"))
        require(flow and request.state.domain == flow["domain"] and same(service.browser(request),flow["browser"]))
        claims, token, domain = flow["claims"], random_id(), flow["domain"]
        with store.tx() as db:
            require(latest(db,flow))
            db.execute("DELETE FROM attempts WHERE browser=?", (flow["browser"],))
            device = db.execute("SELECT * FROM devices WHERE id=?",(flow["device"],)).fetchone()
            previous = exit_state(db,flow["device"])
            if (not device or (previous and previous["nonce"] != flow["exit"])
                    or (device["shared"] and not flow["shared"])
                    or (device["pending"] and not (flow["force"] or flow.get("after_slo")))):
                return back(flow,"error",db)
            if flow["action"]=="close":
                ctx = service.current(db, request)
                if (not ctx or not claims["eligible"] or ctx["id"]!=flow["account"] or ctx["epoch"]!=flow["epoch"]
                        or ctx["sid"]!=flow["closing_sid"] or ctx["subject"]!=claims["subject"]):
                    return back(flow,"error",db)
                store.withdraw(db,ctx,closing=True)
                response = back(flow,"closed",db)
                cookie(response,SID[domain],"",0)
                return response
            try:
                store.create_session(db,flow,claims,token)
            except PermissionError:
                # Count failed MFA attempts in the same transaction, even on refusal.
                store.audit(db,claims["subject"],"login_"+domain,"denied")
                return back(flow,"error",db)
            if flow["force"] or flow.get("after_slo"):
                db.execute("UPDATE devices SET pending=0 WHERE id=?", (flow["device"],))
            result = redirect(service.origins[domain]+"/")
            cookie(result, SID[domain],token)
            return result

    def end_school(flow, resume=False):
        if service.preview or not oidc.end_session_endpoint:
            return back(flow,"out")
        with store.tx() as db:
            state = store.issue(db,"slo",dict(flow=flow,resume=resume),180)
        location = oidc.logout(state=state,redirect_uri=slo_back)
        return redirect(location) if location else back(flow,"error" if resume else "out")

    @app.get("/auth/exit")
    def exit_entry(request: Request):
        flow = store.consume("exit",query(request,"t"))
        require(flow)
        if not bound(request,flow):
            return back(flow,"out")
        with store.tx() as db:
            previous = exit_state(db,flow["device"])
            require(previous and previous["nonce"] == flow["exit"])
        result = end_school(flow)
        mark(result,PENDING,flow["device"])
        return result

    @app.get("/auth/school-logout")
    def logout_link(request: Request):
        # A GET displays a confirmation only. A new POST redeems a single-use, device-bound token.
        device = device_key(request)
        with store.tx() as db:
            require(db.execute("SELECT 1 FROM devices WHERE id=? AND pending=1",(device,)).fetchone())
            row = exit_state(db,device)
            require(row)
            ticket = store.issue(db,"retry-exit",dict(device=device,domain=row["domain"],
                                 browser=row["browser"],exit=row["nonce"]),120)
        home = service.origins["student"] + "/"
        if service.preview or not oidc.end_session_endpoint:
            text = "<p>学校退出服务暂未接入。请在共用设备上关闭所有窗口，并在学校认证平台确认退出。</p>"
        else:
            text = f'<form method="post"><input type="hidden" name="t" value="{ticket}"><button>退出学校统一认证</button></form>'
        return HTMLResponse(f'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>学校统一认证</title><h1>交我心已退出</h1>{text}<a href="{home}">返回公开入口与人工求助</a></html>')

    @app.post("/auth/school-logout")
    async def retry_exit(request: Request):
        require(source_ok(request,central))
        require(len(await request.body()) < 256,400,BAD)
        values = parse_qs((await request.body()).decode()).get("t",[])
        flow = store.consume("retry-exit",values[0]) if len(values)==1 else None
        require(bound(request,flow))
        with store.tx() as db:
            previous = exit_state(db,flow["device"])
            require(previous and previous["nonce"] == flow["exit"])
        return end_school(flow)

    @app.get("/auth/signed-out")
    def signed_out(request: Request):
        state = store.consume("slo",query(request,"state"))
        require(state and bound(request,state["flow"]))
        flow = state["flow"]
        # A browser redirect alone is not proof of termination unless the school's contract guarantees it.
        if not service.cfg.confirmed_slo or "error" in request.query_params:
            return back(flow,"error" if state["resume"] else "out")
        with store.tx() as db:
            previous = exit_state(db,flow["device"])
            require((previous["nonce"] if previous else "") == flow["exit"])
            if state["resume"]:
                require(latest(db,flow))
            db.execute("UPDATE devices SET pending=0 WHERE id=?", (flow["device"],))
        result = begin_oidc(flow,True) if state["resume"] else back(flow,"done")
        cookie(result,PENDING,"",0)
        return result
