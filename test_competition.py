"""Unified student entry, local-only startup, consent and model routing."""
from argparse import Namespace
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from fastapi import HTTPException
import start_competition as launch
from model_settings import model_disclosure, completion_options
from campus import business
from campus.service import Campus, Settings, canonical_origin, member_app, validate_origin
from campus.store import Store
from deploy.init_environment import initialize
import test_member_auth as auth
from test_campus_business import turn
from test_campus_records import profile, checkin
from test_campus_review import choose, piece


class CompetitionBoot(TestCase):
    def test_minimax_m4_independent_key_endpoint_consent_and_stream(self):
        env = dict(JWX_MODEL_PROVIDER="minimax", LLM_API_KEY="old-school-key",
                   DEEPSEEK_API_KEY="old-flash-key", LLM_BASE_URL=launch.FLASH_BASE_URL)
        with patch.dict(os.environ, env, clear=True):
            for bad in ("", "foo bar", "foo\nbar"):
                os.environ["MINIMAX_API_KEY"] = bad
                with self.assertRaises(ValueError):
                    launch.configure_model(True, development=False)
                self.assertEqual(os.environ["JWX_CAMPUS_MODEL"], "0")
            os.environ["MINIMAX_API_KEY"] = "m4-test"
            launch.configure_model(True, development=False)
            base = os.environ["LLM_BASE_URL"]
            self.assertEqual(base, "https://api.minimax.cn/v1")
            self.assertEqual(os.environ["LLM_ALLOWED_BASE_URL"], base)
            self.assertEqual(os.environ["LLM_MODEL"], "MiniMax-M4")
            self.assertEqual(os.environ["LLM_API_KEY"], "m4-test")
            recipient, version = model_disclosure(base)
            self.assertIn("MiniMax-M4", recipient)
            for other in (launch.DEFAULT_BASE_URL, launch.FLASH_BASE_URL):
                self.assertNotEqual(version, model_disclosure(other)[1])
            payload = {"temperature": 0.2, "stream": True}
            completion_options(base, payload)
            self.assertEqual(payload, {"stream": True, "reasoning_effort": "low"})
            received = []
            lines = [b"data: " + json.dumps({"choices": [{"delta": d}]}).encode()
                     for d in ({"reasoning_content": "private"}, {"content": '{"reply":"ok"}'})]
            result = business.model.model_stream(lines, received.append)
            self.assertEqual(json.loads(result)["reply"], "ok")
            self.assertEqual(received, [{"type": "delta", "text": "ok"}])

    def test_flash_uses_separate_credentials_and_pinned_route(self):
        env = dict(JWX_MODEL_PROVIDER="deepseek", LLM_API_KEY="school-test",
                   LLM_BASE_URL=launch.DEFAULT_BASE_URL, LLM_ALLOWED_BASE_URL=launch.DEFAULT_BASE_URL)
        with patch.dict(os.environ, env, clear=True):
            with self.assertRaises(ValueError):
                launch.configure_model(True, development=False)
            self.assertEqual(os.environ["JWX_CAMPUS_MODEL"], "0")
            os.environ["DEEPSEEK_API_KEY"] = "flash-test"
            launch.configure_model(True, development=False)
            self.assertEqual(os.environ["LLM_API_KEY"], "flash-test")
            self.assertEqual(os.environ["LLM_BASE_URL"], "https://api.deepseek.com")
            self.assertEqual(os.environ["LLM_ALLOWED_BASE_URL"], "https://api.deepseek.com")
            self.assertEqual(os.environ["LLM_MODEL"], "deepseek-flash")
            self.assertEqual(os.environ["JWX_CAMPUS_MODEL"], "1")
        with patch.dict(os.environ, dict(JWX_MODEL_PROVIDER="other", LLM_API_KEY="test"), clear=True):
            with self.assertRaises(ValueError):
                launch.configure_model(True, development=False)

    def test_setup_does_not_overwrite_secrets_or_accept_env_injection(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "service.env"
            for domain, key in (("http://test.local", "only-for-tests"),
                                ("https://test.local", "only-for-tests\nENV=1")):
                with self.assertRaises(ValueError):
                    initialize(domain, key, path)
            initialize(auth.ORIGIN, "only-for-tests", path)
            settings = dict(line.split("=", 1) for line in path.read_text().splitlines())
            self.assertEqual(settings["JWX_ORIGIN"], auth.ORIGIN)
            self.assertEqual(len(bytes.fromhex(settings["JWX_MASTER_KEY"])), 32)
            if os.name == "posix":
                self.assertEqual(path.stat().st_mode & 0o077, 0)
            with self.assertRaises(FileExistsError):
                initialize(auth.ORIGIN, "other-test-key", path)

    def test_local_key_is_durable_and_never_replaced(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {}, clear=True):
            directory = Path(tmp)
            first = launch.master_key(directory, development=True)
            self.assertEqual(len(first), 32)
            self.assertEqual(first, launch.master_key(directory, development=True))
            with self.assertRaises(ValueError):
                launch.master_key(directory, development=False)
            (directory / "development.key").unlink()
            (directory / "records.sqlite3").touch()
            with self.assertRaises(ValueError):
                launch.master_key(directory, development=True)
            with patch.dict(os.environ, JWX_MASTER_KEY=first.hex()):
                self.assertEqual(first, launch.master_key(directory, development=False))

    def test_incomplete_restore_is_not_a_new_install(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            launch.check_data_pair(directory)
            (directory / "identity.sqlite3").write_bytes(b"partial")
            with self.assertRaises(ValueError):
                launch.check_data_pair(directory)
            (directory / "records.sqlite3").touch()
            with self.assertRaises(ValueError):
                launch.check_data_pair(directory)

    def test_unsafe_network_flags_rejected_before_app_start(self):
        for origin in ("http://10.0.0.1", "https://user@host", "https://example.org/path",
                       "https://example.org:0", "http://localhost.example.org"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                validate_origin(origin)
        self.assertEqual(validate_origin("https://example.org:8443").port, 8443)
        self.assertEqual(canonical_origin("https://example.org:443"), "https://example.org")
        self.assertEqual(canonical_origin("http://127.0.0.1:80"), "http://127.0.0.1")
        for flags in ({"origin": None, "bind": "0.0.0.0"}, {"origin": "http://example.org"},
                      {"proxy": True, "bind": "0.0.0.0"}, {"proxy": False},
                      {"proxy": True, "cert": "other"}):
            args = dict(port=8790, origin="https://example.org", bind="127.0.0.1",
                        cert=None, key=None, proxy=False, data_dir="/unused")
            args.update(flags)
            with self.subTest(flags=flags), self.assertRaises(ValueError):
                launch.serve(Namespace(**args))

    def test_no_fallback_to_desktop_config_in_production(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(ValueError):
                launch.configure_model(True, development=False)
            launch.configure_model(False, development=True)
            self.assertEqual(os.environ["JWX_CAMPUS_MODEL"], "0")
            with self.assertRaises(ValueError):
                launch.configure_model(True, development=True)
        with patch.dict(os.environ, {"LLM_API_KEY": "test-only"}, clear=True), patch.object(
                launch, "load_model_config", return_value=dict(base_url=launch.DEFAULT_BASE_URL,
                                                            model=launch.DEFAULT_MODEL, key="test-only")):
            launch.configure_model(True, development=False)
            self.assertEqual(os.environ["JWX_CAMPUS_REVIEW"], "1")
            os.environ["LLM_ALLOWED_BASE_URL"] = "https://other.invalid"
            with self.assertRaises(ValueError):
                launch.configure_model(True, development=False)

    def test_never_attach_another_identity_store(self):
        with TemporaryDirectory() as tmp:
            wrong = Store(tmp, os.urandom(32), "urn:campus")
            with self.assertRaises(ValueError):
                member_app(auth.ORIGIN, wrong)

    def test_minimax_has_no_shared_school_budget(self):
        store = Mock(preview=False)
        service = Campus(Settings({"student": auth.ORIGIN}, "", independent=True, guest_only=True), store, None)
        with patch.dict(business.model.MODEL_CONFIG, base_url=launch.MINIMAX_BASE_URL):
            for _ in range(45):
                service.reserve_model()
            self.assertFalse(service._model_calls)
            store.rate.return_value = False
            request = Mock()
            request.state.limited = False
            with self.assertRaises(HTTPException) as busy:
                service.limit(request, {"id": "test"}, "chat", 20)
            self.assertEqual(busy.exception.status_code, 429)

    @patch.dict(business.model.MODEL_CONFIG, base_url=launch.DEFAULT_BASE_URL)
    def test_school_budget_slides_across_minutes(self):
        with TemporaryDirectory() as tmp:
            store = Store(tmp, os.urandom(32), "urn:jwx:members")
            service = Campus(Settings({"student": auth.ORIGIN}, "", independent=True), store, None)
            with patch("campus.service.time.monotonic", return_value=58) as timer:
                for _ in range(20):
                    service.reserve_model()
                timer.return_value = 61
                with self.assertRaises(HTTPException) as busy:
                    service.reserve_model()
                self.assertEqual(busy.exception.status_code, 429)
                timer.return_value = 118
                service.reserve_model()


class CompetitionModel(TestCase):
    setUp = auth.MemberTests.setUp
    new, enter, session = auth.MemberTests.new, auth.MemberTests.enter, auth.MemberTests.session
    post, agree, headers = auth.MemberTests.post, auth.MemberTests.agree, auth.MemberTests.headers

    def test_guest_rag_only_on_consent_and_no_history(self):
        message = {"turns": [turn("一到期末考试复习就很焦虑，担心成绩，怎么办？")]}
        sink = Mock(return_value=json.dumps({"reply": "测试内容", "facts": [
            {"text": "", "sources": []} for _ in range(3)]}))
        with patch.object(business, "model_enabled", return_value=True), \
             patch.object(business, "_transport", return_value=sink), \
             patch.object(business.model, "run_support_workflow", side_effect=lambda work: work()):
            self.enter("guest", {})
            ctx = self.agree()
            change = {"enabled": True, "version": ctx["modelVersion"]}
            self.assertEqual(self.post("/api/chat", message).status_code, 403)
            sink.assert_not_called()
            self.assertEqual(self.post("/api/model", change).status_code, 200)
            self.assertEqual(self.session()["reviewAvailable"], os.getenv("JWX_CAMPUS_REVIEW") == "1")
            self.assertEqual(self.post("/api/chat", message).status_code, 200)
            payload = json.loads(sink.call_args.args[1]["messages"][1]["content"])
            self.assertTrue(payload["psychology_knowledge"]["passages"])
            self.assertEqual(self.post("/api/model", dict(change, enabled=False)).status_code, 200)
            self.assertEqual(self.post("/api/chat", message).status_code, 403)
            sink.assert_called_once()
            with self.store.tx() as db:
                self.assertFalse(db.execute("SELECT 1 FROM vault.personal").fetchone())

    def test_member_only_selected_material_goes_into_review(self):
        sink = Mock(return_value=json.dumps({"observations": [
            {"text": "你记下了图书馆复习。", "sourceRefs": ["N1"]}]}))
        with patch.object(business, "model_enabled", return_value=True), \
             patch.dict(os.environ, JWX_CAMPUS_REVIEW="1"), \
             patch.object(business, "_transport", return_value=sink):
            self.enter()
            self.assertTrue(self.agree(model=True)["reviewAvailable"])
            data = profile(checkins=[checkin(savedAt=self.now * 1000, note="图书馆复习", happyMoment="未选私密片段")])
            self.assertEqual(self.post("/api/records", dict(revision=0, data=data)).status_code, 200)
            selection = choose(pieces=[piece()])
            ready = self.post("/api/review/preview", dict(selection=selection, revision=1)).json()
            self.assertEqual(ready["mode"], "remote")
            sink.assert_not_called()
            response = self.post("/api/review/generate", dict(selection=selection, ticket=ready["ticket"]))
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["draft"]["mode"], "remote")
            sink.assert_called_once()
            self.assertIn("图书馆复习", str(sink.call_args.args[1]))
            self.assertNotIn("未选私密片段", str(sink.call_args.args[1]))
