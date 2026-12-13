"""In-process account tests using synthetic identities and temporary databases."""
from concurrent.futures import ThreadPoolExecutor
import os
from tempfile import TemporaryDirectory
from threading import Event
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

from campus import member_auth
from campus.service import member_app
from campus.store import Store
from test_campus_records import chat


ORIGIN = "https://test.local"
COOKIE = "__Host-jwx-member"
USER = {"username": "Fictional_77-X", "password": "Only-a-test-password-19"}


class MemberTests(TestCase):
    def setUp(self):
        self.now = 1_800_000_000
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.store = Store(directory.name, os.urandom(32), "urn:jwx:members", clock=lambda: self.now)
        self.app = member_app(ORIGIN, self.store)
        self.client = self.new()

    def new(self):
        client = TestClient(self.app, base_url=ORIGIN, follow_redirects=False)
        self.addCleanup(client.close)
        return client

    def session(self, client=None):
        response = (client or self.client).get("/api/session")
        self.assertEqual(response.status_code, 200)
        return response.json()

    def headers(self, session):
        return {"Origin": ORIGIN, "X-CSRF-Token": session["csrf"], "X-Workspace": session.get("binding", "")}

    def post(self, path, data, client=None):
        return (client or self.client).post(path, json=data, headers=self.headers(self.session(client)))

    def enter(self, action="register", user=USER, client=None):
        response = self.post("/auth/" + action, user, client)
        self.assertEqual(response.json(), {"ok": True})
        return self.session(client)

    def agree(self, client=None, model=False):
        current = self.session(client)
        data = dict(core=True, model=model, version=current["version"], modelVersion=current["modelVersion"])
        self.assertEqual(self.post("/api/consent", data, client).status_code, 200)
        return self.session(client)

    def assert_empty(self):
        with self.store.tx() as db:
            for table in ("accounts", "member_logins", "sessions", "exits", "jobs", "consent", "vault.personal"):
                self.assertEqual(db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0, table)

    def test_directory_availability_matches_deployment(self):
        with patch.dict(os.environ, JWX_CAMPUS_DIRECTORY="off"):
            self.assertFalse(self.enter("guest", {})["directoryAvailable"])
        with patch.dict(os.environ, JWX_CAMPUS_DIRECTORY="approved"):
            self.assertTrue(self.session()["directoryAvailable"])

    def test_only_same_origin_json_with_session_bound_csrf(self):
        anonymous = self.session()
        self.assertTrue(anonymous["independent"])
        self.assertFalse(anonymous["guest"] or anonymous["authenticated"])
        hdr = self.headers(anonymous)
        for headers in ({}, {"Origin": ORIGIN}, {"X-CSRF-Token": hdr["X-CSRF-Token"]},
                        dict(hdr, Origin="https://other.test")):
            self.assertEqual(self.client.post("/auth/guest", json={}, headers=headers).status_code, 403)
        self.assertEqual(self.client.post("/auth/login", data=USER, headers=hdr).status_code, 400)
        self.assertEqual(self.new().post("/auth/guest", json={}, headers=hdr).status_code, 403)
        self.assertEqual(self.post("/auth/guest", {"role": "admin"}).status_code, 400)
        self.assertEqual(self.post("/auth/login", dict(USER, domain="admin")).status_code, 400)
        self.assertEqual(self.post("/auth/close", {"password": USER["password"]}).status_code, 401)
        for path in ("/auth/start", "/auth/choose", "/api/admin/status", "/console"):
            self.assertEqual(self.client.get(path).status_code, 404)
        for name in ("ab", "a" * 33, "a.b", "名字测", "guest:test", 123):
            self.assertEqual(self.post("/auth/register", dict(USER, username=name)).status_code, 400)
        for password in ("a" * 9, "b" * 129, None, 1234567890):
            self.assertEqual(self.post("/auth/register", dict(USER, password=password)).status_code, 400)
        self.assert_empty()

    def test_https_and_loopback_have_separate_cookie_policies(self):
        with self.assertRaises(ValueError):
            member_app("http://test.local", self.store)
        local = "http://127.0.0.1:8790"
        for origin, name in ((ORIGIN, COOKIE), (local, "jwx-dev-session")):
            client = TestClient(member_app(origin, self.store), base_url=origin)
            self.addCleanup(client.close)
            headers = {"Origin": origin, "X-CSRF-Token": self.session(client)["csrf"]}
            response = client.post("/auth/guest", json={}, headers=headers)
            self.assertEqual(response.status_code, 200)
            self.assertIn(name, client.cookies)
            line = response.headers["set-cookie"].lower()
            self.assertIn("httponly", line)
            self.assertIn("samesite=lax", line)
            self.assertEqual("secure" in line, origin == ORIGIN)
            self.assertTrue(self.session(client)["guest"])
            headers["X-CSRF-Token"] = self.session(client)["csrf"]
            self.assertEqual(client.post("/auth/logout", json={}, headers=headers).json()["redirect"], origin + "/")
            self.assertNotIn(name, client.cookies)
        self.assert_empty()

    def test_sign_in_uses_only_own_account_and_existing_consent(self):
        first = self.enter()
        self.assertFalse(first["core"] or first["model"] or first["guest"] or first["role"])
        self.assertEqual(self.client.get("/api/records", headers=self.headers(first)).status_code, 403)
        cookie = self.client.cookies[COOKIE]
        copied = self.new()
        copied.cookies.set(COOKIE, cookie)
        self.assertFalse(self.session(copied)["authenticated"])
        for action, data in (("login", USER), ("register", USER), ("guest", {})):
            self.assertEqual(self.post("/auth/" + action, data).status_code, 409)
        with patch("campus.service.Campus.enabled", return_value=True):
            self.agree(model=True)
            self.assertNotEqual(cookie, self.client.cookies[COOKIE])
            self.assertEqual(self.client.post("/auth/logout", json={}, headers=self.headers(first)).status_code, 403)
            self.assertEqual(self.post("/api/records", {"data": chat(), "revision": 0}).status_code, 200)
            result = self.post("/auth/logout", {})
            self.assertEqual(result.json(), {"ok": True, "redirect": ORIGIN + "/"})
            self.assertNotIn(COOKIE, self.client.cookies)
            self.assertFalse(self.session()["authenticated"])
            wrong = self.post("/auth/login", dict(USER, password="another-test-password"))
            absent = self.post("/auth/login", dict(USER, username="unused_33"))
            self.assertEqual(wrong.status_code, 401)
            self.assertEqual(wrong.json(), absent.json())
            self.enter("guest", {})
            again = self.enter("login", dict(USER, username=USER["username"].upper()))
            self.assertTrue(again["core"] and again["model"])
            self.assertEqual(self.client.get("/api/records", headers=self.headers(again)).json()["data"], chat())
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM accounts").fetchone()[0], 1)

    def test_different_owners_are_isolated_and_a_block_survives_reauthentication(self):
        self.enter()
        first = self.agree()
        self.assertEqual(self.post("/api/records", {"data": chat(), "revision": 0}).status_code, 200)
        other = self.new()
        self.enter("register", dict(USER, username="Other_member"), other)
        second = self.agree(other)
        self.assertEqual(other.get("/api/records", headers=self.headers(first)).status_code, 403)
        self.assertEqual(other.get("/api/records", headers=self.headers(second)).json()["data"], {})
        with self.store.tx() as db:
            sid = self.store.mac("session", self.client.cookies[COOKIE])
            db.execute("UPDATE accounts SET blocked=1 WHERE id=(SELECT account FROM sessions WHERE id=?)", (sid,))
        self.assertFalse(self.session()["authenticated"])
        self.assertEqual(self.post("/auth/login", USER).status_code, 401)
        self.assertFalse(self.session()["authenticated"])
        self.assertTrue(self.session(other)["authenticated"])

    def test_name_uniqueness_hashing_and_file_permissions(self):
        clients = [self.client, self.new()]
        names = [USER["username"].upper(), USER["username"].lower()]
        with ThreadPoolExecutor(2) as pool:
            pending = [pool.submit(self.post, "/auth/register", dict(USER, username=name), client)
                       for client, name in zip(clients, names)]
            codes = [future.result().status_code for future in pending]
        self.assertEqual(sorted(codes), [200, 409])
        other = self.enter("register", dict(USER, username="admin"), clients[codes.index(409)])
        self.assertFalse(other["role"])
        with self.store.tx() as db:
            rows = db.execute("SELECT * FROM member_logins").fetchall()
            self.assertEqual(len(rows), 2)
            self.assertNotEqual(rows[0]["salt"], rows[1]["salt"])
            self.assertNotEqual(rows[0]["verifier"], rows[1]["verifier"])
            self.assertTrue(self.store.log(db))
        for path in (self.store.path, self.store.vault):
            if os.name == "posix":
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            content = path.read_bytes().lower()
            for value in USER.values():
                self.assertNotIn(value.lower().encode(), content)

    def test_guest_cannot_write_and_is_removed_on_all_session_end_paths(self):
        ids = set()
        for action in ("logout", "sweep", "expire", "replace"):
            guest = self.enter("guest", {})
            self.assertTrue(guest["authenticated"] and guest["guest"])
            self.assertFalse(guest["core"] or guest["model"])
            with self.store.tx() as db:
                ids.add(db.execute("SELECT subject FROM accounts").fetchone()[0])
            self.agree()
            self.assertEqual(self.post("/api/records", {"data": chat(), "revision": 0}).status_code, 403)
            self.assertEqual(self.post("/api/review/preview", {}).status_code, 403)
            self.assertEqual(self.post("/auth/close", {"password": USER["password"]}).status_code, 403)
            if action == "logout":
                self.assertEqual(self.post("/api/withdraw", {"confirm": True}).status_code, 200)
                self.assertEqual(self.post("/auth/logout", {}).status_code, 200)
            elif action == "replace":
                actual = self.enter()
                self.assertFalse(actual["guest"] or actual["core"] or actual["model"])
                with self.store.tx() as db:
                    self.assertEqual(db.execute("SELECT COUNT(*) FROM accounts").fetchone()[0], 1)
                    self.assertIsNone(db.execute("SELECT 1 FROM consent").fetchone())
                break
            else:
                self.now += 1801
                if action == "sweep":
                    self.store.sweep()
                else:
                    self.assertFalse(self.session()["authenticated"])
            self.assert_empty()
        self.assertEqual(len(ids), 4)
        self.assertTrue(all(value.startswith("guest:") for value in ids))

    def test_close_reauthenticates_and_erases_all_generations_and_sessions(self):
        self.enter()
        self.agree()
        for index in range(2):
            self.assertEqual(self.post("/api/records", {"data": chat(), "revision": 0}).status_code, 200)
            if not index:
                self.assertEqual(self.post("/api/withdraw", {"confirm": True}).status_code, 200)
                self.agree()
        other = self.new()
        self.enter("login", USER, other)
        self.assertEqual(self.post("/auth/close", {"password": "incorrect-pass"}).status_code, 401)
        self.assertEqual(self.session()["revision"], 1)
        response = self.post("/auth/close", {"password": USER["password"]})
        self.assertEqual(response.json(), {"ok": True, "redirect": ORIGIN + "/"})
        self.assertFalse(self.session()["authenticated"] or self.session(other)["authenticated"])
        self.assert_empty()
        self.assertEqual(self.post("/auth/login", USER).status_code, 401)
        self.assertFalse(self.enter()["core"])
        self.assertEqual(self.agree()["revision"], 0)

    def test_concurrent_close_and_reregister_do_not_revive_an_old_session(self):
        self.enter()
        ready, resume = Event(), Event()
        derive = member_auth._derive

        def delayed(*args):
            result = derive(*args)
            ready.set()
            self.assertTrue(resume.wait(10))
            return result

        other = self.new()
        with ThreadPoolExecutor(1) as pool:
            try:
                with patch.object(member_auth, "_derive", delayed):
                    pending = pool.submit(self.post, "/auth/login", USER, other)
                    self.assertTrue(ready.wait(10))
                self.assertEqual(self.post("/auth/close", {"password": USER["password"]}).status_code, 200)
                self.enter()
            finally:
                resume.set()
            self.assertEqual(pending.result().status_code, 409)
        self.assertFalse(self.session(other)["authenticated"])

    def test_rate_limit_survives_browser_change_and_resets(self):
        self.enter()
        for _ in range(7):
            response = self.post("/auth/login", dict(USER, password="incorrect-pass"), self.new())
            self.assertEqual(response.status_code, 401)
        self.assertEqual(self.post("/auth/login", USER, self.new()).status_code, 429)
        self.now += 61
        self.store.sweep()
        self.assertEqual(self.post("/auth/login", USER, self.new()).status_code, 200)

    def test_small_registration_burst_waits_for_password_workers(self):
        users = [dict(USER, username=f"Group_{i}") for i in range(6)]
        clients = [self.new() for _ in users]
        with ThreadPoolExecutor(len(users)) as pool:
            pending = [pool.submit(self.post, "/auth/register", user, client)
                       for user, client in zip(users, clients)]
            self.assertEqual([task.result().status_code for task in pending], [200] * len(users))
        self.assertEqual(len({self.session(client)["binding"] for client in clients}), len(users))

    def test_full_password_queue_returns_retryable_error(self):
        with patch.object(member_auth, "_ADMISSION", member_auth.threading.BoundedSemaphore(0)):
            response = self.post("/auth/register", USER)
            self.assertEqual(response.status_code, 429)
            self.assertEqual(response.json()["detail"], member_auth.CAPACITY)
        self.assertTrue(self.enter()["authenticated"])
