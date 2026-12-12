"""Full ASGI boundary: synthetic IDs, isolated temporary databases and no outgoing HTTP."""
import os
import re
from tempfile import TemporaryDirectory
from unittest import TestCase, skipUnless
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from campus.service import Settings, create_app
from campus.store import Store
from test_campus_records import chat

STUDENT, ADMIN, LOGIN = ("https://" + domain + ".test" for domain in ("student", "admin", "login"))
HOSTS = dict(student=STUDENT, admin=ADMIN, login=LOGIN)
GUIDE = "https://guide.test/"
COOKIE = "__Host-jwx-student"


def query(url, name):
    return parse_qs(urlsplit(url).query)[name][0]


class School:
    can_force = True
    redirect_uri = LOGIN + "/auth/callback"
    post_logout_redirect_uri = LOGIN + "/auth/signed-out"
    end_session_endpoint = "https://idp.test/logout"

    def authorize(self, **kwargs):
        self.request = kwargs
        return "https://idp.test/login?state=" + kwargs["state"]

    def exchange(self, **kwargs):
        self.exchange_args = kwargs
        return dict(sub="test-001", eligible=True, mfa=False, until=0,
                    auth_time=kwargs["started"], rebound=False)

    def logout(self, *, state, redirect_uri):
        return self.end_session_endpoint + "?state=" + state


class ServiceTests(TestCase):
    def setUp(self):
        self.now = 1_800_000_000
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.settings = Settings(HOSTS, GUIDE)
        self.db = Store(self.tmp, b"synthetic-server-secret-12345678", "urn:test", preview=True, clock=lambda:self.now)
        self.app = create_app(self.settings, self.db)
        self.client = self.new()

    def new(self, url=STUDENT):
        client = TestClient(self.app, base_url=url, follow_redirects=False)
        self.addCleanup(client.close)
        return client

    def session(self, client=None):
        return (client or self.client).get("/api/session").json()

    def headers(self, ctx, origin=STUDENT):
        return {"Origin":origin, "X-CSRF-Token":ctx["csrf"], "X-Workspace":ctx.get("binding","")}

    def post(self, path, body, client=None):
        client = client or self.client
        return client.post(path, json=body, headers=self.headers(self.session(client),str(client.base_url).rstrip("/")))

    def choose(self, who="student-a", client=None, shared=False, closing=False):
        client = client or self.client
        start = (self.post("/auth/close",{"confirm":True},client) if closing else
                 self.post("/auth/start",{"view":"https://other.test/","shared":shared},client))
        self.assertEqual(start.status_code,200)
        form = client.get(start.json()["redirect"],follow_redirects=True)
        self.assertEqual(form.status_code,200)
        state = re.search('name="state" value="([^"]+)"',form.text)[1]
        choice = client.post(LOGIN+"/auth/choose",headers={"Origin":LOGIN},
                             data={"identity":who,"state":state})
        self.assertEqual(choice.status_code,303)
        return choice.headers["location"]

    def login(self, who="student-a", client=None, shared=False):
        client = client or self.client
        location = self.choose(who, client, shared)
        self.assertEqual(client.get(location).status_code,303)
        ctx = self.session(client)
        self.assertTrue(ctx["authenticated"])
        self.assertEqual(ctx["view"],"home")
        return ctx

    def agree(self, client=None):
        ctx = self.session(client)
        response = self.post("/api/consent", dict(core=True,model=False,version=ctx["version"],
                             modelVersion=ctx["modelVersion"]),client)
        self.assertEqual(response.status_code,200)
        return self.session(client)

    def test_domains_and_unconsented(self):
        self.assertEqual(self.client.get("/api/records").status_code,401)
        self.assertEqual(self.client.get("/api/admin/status").status_code,404)
        self.assertEqual(self.client.post("/api/guide",json={}).status_code,404)
        self.assertEqual(self.client.get(ADMIN+"/api/records").status_code,404)
        self.assertEqual(self.client.get(LOGIN+"/api/session").status_code,404)
        self.assertEqual(self.client.get(GUIDE).status_code,400)
        ctx = self.login()
        self.assertEqual(self.client.get("/api/records",headers=self.headers(ctx)).status_code,403)
        self.assertEqual(self.client.get("/space").headers["location"],"/account")
        self.assertIn("no-store",self.client.get("/api/session").headers["cache-control"])
        cookie = self.client.cookies[COOKIE]
        consent = self.agree()
        self.assertNotEqual(cookie, self.client.cookies[COOKIE])
        self.assertFalse(consent["model"])
        self.assertEqual(self.client.get("/api/records",headers=self.headers(ctx)).status_code,403)
        self.assertEqual(self.client.get("/api/records",headers=self.headers(consent)).json()["data"],{})

    def test_csrf_and_no_cross_browser_or_replayed_handoff(self):
        url = self.choose()
        self.assertEqual(self.new().get(url).status_code,403)
        self.assertEqual(self.client.get(url).status_code,403)
        url = self.choose()
        self.assertEqual(self.client.get(url.replace(STUDENT,ADMIN)).status_code,403)
        self.assertFalse(self.session()["authenticated"])
        url = self.choose()
        self.assertEqual(self.client.get(url).status_code,303)
        expired = self.client.get(url,headers={"accept":"text/html"})
        self.assertEqual(expired.status_code,403)
        self.assertIn("人工求助方式",expired.text)
        hdr = self.headers(self.session())
        for wrong in ({}, {"Origin":STUDENT}, {"X-CSRF-Token":hdr["X-CSRF-Token"]},
                      dict(hdr,Origin="https://student.test.other.test",Referer=STUDENT+"/")):
            for path in ("/auth/logout","/api/renew"):
                self.assertEqual(self.client.post(path,json={},headers=wrong).status_code,403)
        hdr.pop("Origin")
        hdr["Referer"] = STUDENT+"/account"
        self.assertEqual(self.client.post("/api/renew",json={},headers=hdr).status_code,200)

    def test_stale_login_cannot_reopen_after_signout_or_account_switch(self):
        stale = self.choose(shared=True)
        self.login("student-b")
        self.assertEqual(self.post("/auth/logout",{}).status_code,200)
        self.assertEqual(self.client.get(stale).status_code,403)
        self.assertFalse(self.session()["authenticated"])
        start = self.post("/auth/start",{}).json()["redirect"]
        self.assertIn("重新验证身份",self.client.get(start,follow_redirects=True).text)

    def test_version_upgrade_and_multi_device_write_fence(self):
        self.login()
        active = self.agree()
        other = self.new()
        self.login(client=other)
        data = {"data":chat(), "revision":0}
        self.assertEqual(self.post("/api/records",data).status_code,200)
        self.assertEqual(self.post("/api/records",data,other).status_code,409)
        self.assertEqual(self.post("/api/model",{"enabled":True,"version":active["modelVersion"]},other).status_code,200)
        self.assertEqual(self.client.get("/api/records",headers=self.headers(active)).status_code,403)
        self.assertEqual(self.post("/api/model",{"enabled":False,"version":active["modelVersion"]}).status_code,200)
        self.assertEqual(self.client.get("/api/records",headers=self.headers(self.session())).json()["data"],chat())
        self.app = create_app(Settings(HOSTS,GUIDE,core_version="2"),self.db)
        upgraded = self.new()
        ctx = self.login(client=upgraded)
        self.assertTrue(ctx["hasCoreConsent"])
        self.assertFalse(ctx["core"])
        self.assertEqual(upgraded.get("/api/records",headers=self.headers(ctx)).status_code,403)
        self.assertEqual(self.post("/api/withdraw",{"confirm":True},upgraded).status_code,200)
        self.assertTrue(self.session()["withdrawn"])
        self.assertTrue(self.session(other)["withdrawn"])
        self.agree(upgraded)
        self.db.sweep()
        self.assertEqual(upgraded.get("/api/records",headers=self.headers(self.session(upgraded))).json()["data"],{})

    def test_closure_is_bound_to_same_account_and_receipt(self):
        self.login()
        self.agree()
        other = self.new()
        self.login(client=other)
        wrong = self.client.get(self.choose("student-b",closing=True)).headers["location"]
        self.assertEqual(urlsplit(wrong).path,"/account")
        receipt = "/api/session?receipt="+query(wrong,"receipt")
        self.assertIn("未完成",self.client.get(receipt).json()["notice"])
        self.assertTrue(self.session()["core"])
        right = self.client.get(self.choose(closing=True)).headers["location"]
        self.assertFalse(self.session(other)["authenticated"])
        receipt = "/api/session?receipt="+query(right,"receipt")
        self.assertFalse(other.get(receipt).json()["notice"])
        self.assertIn("已注销", self.client.get(receipt).json()["notice"])
        self.assertFalse(self.client.get(receipt).json()["notice"])
        self.assertFalse(self.client.get("/api/session?result=done").json()["notice"])

    def test_idle_and_absolute_expiration(self):
        first = self.login()
        self.now += 1600
        self.assertEqual(first["idle"],self.session()["idle"])
        self.assertEqual(self.post("/api/renew",{}).status_code,200)
        self.assertEqual(self.session()["idle"], self.now+1800)
        for _ in range(3):
            self.now += 1600
            self.assertEqual(self.post("/api/renew",{}).status_code,200)
        self.now = first["absolute"]-200
        self.assertEqual(self.post("/api/renew",{}).status_code,403)
        self.now += 201
        self.assertFalse(self.session()["authenticated"])
        shared = self.login(shared=True)
        self.assertEqual(shared["idle"],self.now+900)
        self.now += 901
        self.assertFalse(self.session()["authenticated"])

    def test_mfa_and_staff_authority(self):
        admin = self.new(ADMIN)
        admin.get(self.choose("no-mfa",client=admin))
        self.assertFalse(self.session(admin)["authenticated"])
        self.assertEqual(self.login("ops",client=admin)["role"],"ops")
        self.assertEqual(admin.get("/api/admin/status").status_code,200)
        self.assertEqual(self.post("/api/admin/audit",{},admin).status_code,403)
        self.assertEqual(admin.get("/api/records").status_code,404)
        self.assertEqual(self.post("/auth/close",{"confirm":True},admin).status_code,403)
        self.login("ops",client=self.new(ADMIN))
        self.assertFalse(self.session(admin)["authenticated"])

    @skipUnless(os.name == "posix", "校方模式校验 POSIX 私有目录权限；Windows 仅运行预览模式。")
    def test_provider_unavailable_and_no_reauthentication_fallback(self):
        class Unavailable(School):
            def exchange(self, **kwargs):
                raise RuntimeError("sensitive error must not be forwarded")

        idp = Unavailable()
        db = Store(self.tmp,b"synthetic-server-secret-12345678","urn:test",clock=lambda:self.now)
        self.app = create_app(Settings(HOSTS,GUIDE),db,idp)
        self.client = self.new()
        start = self.post("/auth/start",{}).json()["redirect"]
        verify = self.client.get(start).headers["location"]
        login = self.client.get(verify).headers["location"]
        callback = idp.redirect_uri+"?code=example&state="+query(login,"state")
        error = self.client.get(callback,headers={"accept":"text/html"})
        self.assertEqual(error.status_code,503)
        self.assertNotIn("sensitive",error.text)
        self.assertIn("人工求助",error.text)
        idp.can_force = False
        start = self.post("/auth/start",{"shared":True}).json()["redirect"]
        result = self.client.get(start,follow_redirects=True)
        self.assertEqual(str(result.url).split("?")[0],STUDENT+"/")
        self.assertFalse(self.session()["authenticated"])
        self.assertEqual(len(result.history),2)

    def test_pending_retention_review_and_expiry(self):
        self.login()
        self.agree()
        self.post("/api/withdraw",{"confirm":True})
        with self.db.tx() as db:
            db.execute("UPDATE jobs SET hold_until=?,reason='合成暂存'",(self.now+30,))
        self.assertEqual(self.post("/api/review",{}).status_code,200)
        self.db.sweep()
        job = self.session()["jobs"][0]
        self.assertEqual((job["status"],job["review"],job["hold_until"]),("held",1,self.now+30))
        self.now += 31
        self.db.sweep()
        self.assertEqual(self.session()["jobs"][0]["status"],"done")

    @skipUnless(os.name == "posix", "校方模式校验 POSIX 私有目录权限；Windows 仅运行预览模式。")
    def test_offline_oidc_and_confirmed_slo(self):
        idp = School()
        db = Store(self.tmp,b"synthetic-server-secret-12345678","urn:test",clock=lambda:self.now)
        self.app = create_app(Settings(HOSTS,GUIDE,confirmed_slo=True),db,idp)
        self.client = self.new()
        self.assertEqual(self.client.post(LOGIN+"/auth/choose").status_code,404)
        def begin():
            url = self.post("/auth/start",{}).json()["redirect"]
            verify = self.client.get(url).headers["location"]
            return self.client.get(verify).headers["location"]
        login = begin()
        self.assertFalse(idp.request["force"])
        callback = idp.redirect_uri+"?code=example&state="+query(login,"state")
        finish = self.client.get(callback).headers["location"]
        self.assertEqual(idp.exchange_args["verifier"],idp.request["verifier"])
        self.assertEqual(self.client.get(callback).status_code,403)
        self.assertEqual(self.client.get(finish).status_code,303)
        self.assertTrue(self.session()["authenticated"])
        exit_url = self.post("/auth/logout",{}).json()["redirect"]
        self.assertFalse(self.session()["authenticated"])
        begin()
        self.assertTrue(idp.request["force"])
        logout = self.client.get(exit_url).headers["location"]
        self.assertEqual(self.client.get(exit_url).status_code,403)
        ack = idp.post_logout_redirect_uri+"?state="+query(logout,"state")
        receipt = self.client.get(ack).headers["location"]
        self.assertEqual(self.client.get(ack).status_code,403)
        notice = self.client.get("/api/session?receipt="+query(receipt,"receipt")).json()["notice"]
        self.assertIn("已退出交我心与学校",notice)
        begin()
        self.assertFalse(idp.request["force"])
