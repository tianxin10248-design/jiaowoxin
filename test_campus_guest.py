"""Campus HTTP visitors cannot register, log in or save personal records."""
from argparse import Namespace
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
import json

from fastapi.testclient import TestClient

from campus.origins import canonical_origin, validate_origin
from campus.service import member_app
from campus.store import Store
import start_competition as launch


ORIGIN = "http://10.116.3.38:8080"


class CampusGuestTests(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.store = Store(directory.name, os.urandom(32), "urn:jwx:members")
        self.app = member_app(ORIGIN, self.store, guest_only=True)
        self.client = TestClient(self.app, base_url=ORIGIN, follow_redirects=False)
        self.addCleanup(self.client.close)

    def session(self):
        response = self.client.get("/api/session")
        self.assertEqual(response.status_code, 200)
        return response.json()

    def post(self, path, data):
        state = self.session()
        return self.client.post(path, json=data, headers={"Origin": ORIGIN,
            "X-CSRF-Token": state["csrf"], "X-Workspace": state.get("binding", "")})

    def enter(self):
        self.assertEqual(self.post("/auth/guest", {}).status_code, 200)
        state = self.session()
        self.assertEqual(self.post("/api/consent", dict(core=True, model=False,
            version=state["version"], modelVersion=state["modelVersion"])).status_code, 200)

    def test_guest_renewal_preserves_binding_and_has_a_hard_deadline(self):
        now = self.store.now()
        self.store.clock = lambda: now
        self.enter()
        initial = self.session()
        now = initial["idle"] - 60
        self.assertEqual(self.session()["idle"], initial["idle"])
        while initial["absolute"] - now > 300:
            self.assertEqual(self.post("/api/renew", {}).status_code, 200)
            current = self.session()
            self.assertEqual(current["binding"], initial["binding"])
            self.assertEqual(current["absolute"], initial["absolute"])
            self.assertFalse(current["model"])
            self.assertGreater(current["expires"], now + 60)
            now = current["expires"] - 60
        self.assertEqual(self.post("/api/renew", {}).status_code, 403)
        now = initial["absolute"]
        self.assertFalse(self.session()["authenticated"])
        self.assertEqual(self.post("/api/renew", {}).status_code, 401)

    def test_resource_catalog_available_without_model_consent(self):
        self.enter()
        status = self.client.get("/api/status").json()
        self.assertFalse(status["configured"])
        self.assertEqual({row["id"] for row in status["resources"]},
                         {"aid", "housing", "career", "network", "counseling", "rights"})
        self.assertFalse(self.session()["model"])

    def test_official_flash_needs_new_consent(self):
        self.enter()
        old = self.session()
        with patch("campus.business.model_enabled", return_value=True):
            self.assertEqual(self.post("/api/model", {"enabled":True,"version":old["modelVersion"]}).status_code, 200)
            old = self.session()
            self.assertTrue(old["model"])
            with patch.dict("campus.business.model.MODEL_CONFIG", base_url=launch.FLASH_BASE_URL,
                            model=launch.FLASH_MODEL, key="test-only"):
                app = member_app(ORIGIN, self.store, guest_only=True)
                with TestClient(app, base_url=ORIGIN, cookies=self.client.cookies) as client:
                    current = client.get("/api/session").json()
                    self.assertTrue(current["authenticated"] and current["core"])
                    self.assertFalse(current["model"])
                    self.assertIn("DeepSeek", current["modelRecipient"])
                    self.assertNotEqual(old["modelVersion"], current["modelVersion"])
                    self.assertNotEqual(old["binding"], current["binding"])
                    headers = {"Origin":ORIGIN,"X-CSRF-Token":current["csrf"],"X-Workspace":current["binding"]}
                    denied = client.post("/api/chat", headers=headers, json={
                        "turns":[{"id":1,"role":"student","text":"你好"}]})
                    self.assertEqual(denied.status_code, 403)
                    result = client.post("/api/model", headers=headers,
                                         json={"enabled":True,"version":current["modelVersion"]})
                    self.assertEqual(result.status_code, 200)
                    self.assertTrue(client.get("/api/session").json()["model"])

    def test_private_http_requires_explicit_guest_mode(self):
        with self.assertRaises(ValueError):
            member_app(ORIGIN, self.store)
        for origin in ("http://example.org", "http://8.8.8.8:8080", "http://169.254.1.2",
                       "http://10.116.3.38:0", ORIGIN + "/path", "http://10.116.3.38.evil.test"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                validate_origin(origin, campus_guest=True)
        self.assertEqual(canonical_origin("http://192.168.0.206:80", campus_guest=True),
                         "http://192.168.0.206")

    def test_optional_https_handoff_never_enables_http_credentials(self):
        self.assertNotIn("accountOrigin", self.session())
        for origin in ("http://127.0.0.1", ORIGIN, "https://test.local/evil",
                       "https://user@test.local", "https://test.local#login"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                member_app(ORIGIN, self.store, guest_only=True, account_origin=origin)
        with self.assertRaises(ValueError):
            member_app("https://member.local", self.store, account_origin="https://test.local")
        app = member_app(ORIGIN, self.store, guest_only=True, account_origin="https://test.local:443/")
        with TestClient(app, base_url=ORIGIN) as browser:
            state = browser.get("/api/session").json()
            self.assertEqual(state["accountOrigin"], "https://test.local")
            self.assertTrue(state["guestOnly"])
            for action in ("register", "login"):
                result = browser.post("/auth/" + action, json={},
                                      headers={"Origin": ORIGIN, "X-CSRF-Token": state["csrf"]})
                self.assertEqual(result.status_code, 403)

    def test_accounts_refused_even_with_valid_csrf(self):
        self.assertTrue(self.session()["guestOnly"])
        for path in ("/auth/register", "/auth/login", "/auth/close"):
            self.assertEqual(self.post(path, {"username": "Only_test", "password": "test password"}).status_code, 403)
        self.enter()
        for path in ("/auth/register", "/auth/login", "/auth/close"):
            self.assertEqual(self.post(path, {}).status_code, 403)
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM member_logins").fetchone()[0], 0)

    def test_guest_cookie_consent_query_and_logout(self):
        response = self.client.get("/")
        self.assertIn("jwx-campus-guest-browser=", response.headers["set-cookie"])
        self.assertIn("HttpOnly", response.headers["set-cookie"])
        self.assertNotIn("Secure", response.headers["set-cookie"])
        self.assertEqual(self.client.post("/auth/guest", json={}).status_code, 403)
        self.assertEqual(self.client.get("/api/session", headers={"Host": "other.test"}).status_code, 400)
        self.enter()
        self.assertTrue(self.session()["guest"] and self.session()["core"])
        with patch.dict(os.environ, JWX_CAMPUS_DIRECTORY="approved"):
            result = self.post("/api/school-consultation/query", {"text": "", "filters": {}})
            self.assertEqual(result.json()["available_modes"], result.json()["filter_options"]["modes"])
            self.assertEqual(result.status_code, 200)
        self.assertEqual(self.post("/api/records", {"data": {}, "revision": 0}).status_code, 403)
        self.assertEqual(self.client.get("/space").status_code, 200)
        self.assertEqual(self.post("/auth/logout", {}).json()["redirect"], ORIGIN + "/")
        self.assertFalse(self.session()["authenticated"])
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM accounts").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM vault.personal").fetchone()[0], 0)

    def test_guest_review_is_explicit_and_never_writes_the_vault(self):
        self.enter()
        path = "/api/guest-review/generate"
        body = dict(pieces=[dict(kind="note", text="温暖的阳光 test@example.com")],
                    suggest=False, confirmed=True)
        sink = Mock(return_value=json.dumps({"observations": [
            {"text": "你记下了温暖的阳光。", "sourceRefs": ["N1"]}]}))
        with patch.dict(os.environ, JWX_CAMPUS_REVIEW="1"), \
             patch("campus.business.model_enabled", return_value=True), \
             patch("campus.business._transport", return_value=sink), \
             patch("campus.review_api.run_review_workflow", side_effect=lambda read, send, validate: validate(send(read()))):
            self.assertEqual(self.post(path, body).status_code, 403)
            self.assertEqual(self.post("/api/model", dict(enabled=True, version=self.session()["modelVersion"])).status_code, 200)
            self.assertTrue(self.session()["reviewAvailable"])
            for invalid in (dict(body, confirmed=False), dict(body, scores=[1]),
                            dict(body, pieces=[dict(kind="assessment", text="score")]),
                            dict(body, pieces=[dict(kind="note", text="a"*8001)])):
                self.assertEqual(self.post(path, invalid).status_code, 400)
            sink.assert_not_called()
            result = self.post(path, body)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json()["parts"][0]["refs"], [0])
            sink.assert_called_once()
            self.assertNotIn("test@example.com", str(sink.call_args))
            self.assertEqual(self.post("/api/review/save", {}).status_code, 403)
            self.assertEqual(self.session()["revision"], 0)
            with self.store.tx() as db:
                self.assertFalse(db.execute("SELECT 1 FROM vault.personal").fetchone())

    def test_guest_service_refuses_a_member_database(self):
        with TemporaryDirectory() as directory:
            store = Store(directory, os.urandom(32), "urn:jwx:members")
            client = TestClient(member_app("https://test.local", store), base_url="https://test.local")
            with client:
                session = client.get("/api/session").json()
                response = client.post("/auth/register", json={"username": "Test_member", "password": "Only-a-test-password"},
                    headers={"Origin": "https://test.local", "X-CSRF-Token": session["csrf"]})
                self.assertEqual(response.status_code, 200)
            with self.assertRaises(ValueError):
                member_app(ORIGIN, store, guest_only=True)

    def test_launcher_rejects_public_or_ambiguous_guest_flags(self):
        for change in ({"origin": "http://example.org"}, {"bind": "0.0.0.0"}, {"proxy": True},
                       {"origin": None}, {"origin": "https://test.local"}, {"data_dir": "relative"}):
            values = dict(origin=ORIGIN, bind="192.168.0.206", port=8080, cert=None,
                          key=None, proxy=False, campus_guest=True, data_dir=str(Path.cwd()/"unused"))
            values.update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                launch.serve(Namespace(**values))
