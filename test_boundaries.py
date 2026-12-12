import io
import json
import os
import tempfile
import unittest
from datetime import datetime, timezone
from email.message import Message
from pathlib import Path
from unittest.mock import patch

import model_settings
import school_consultation as school
from test_chat_model import server


def frames(*chunks):
    for part in chunks:
        event = {"choices": [{"delta": {"content": part}}]}
        yield b"data: " + json.dumps(event).encode()


def post(path, data, length=None):
    handler = object.__new__(server.Handler)
    handler.path = "/api/" + path
    body = json.dumps(data).encode()
    handler.headers = Message()
    handler.headers["Content-Type"] = "application/json"
    handler.headers["Content-Length"] = str(len(body)) if length is None else length
    handler.rfile = io.BytesIO(body)
    handler.local_request = lambda: True
    replies = []
    handler.send_json = lambda status, result: replies.append((status, result))
    handler.do_POST()
    return replies[0]


class BoundaryTests(unittest.TestCase):
    def test_split_reasoning_never_previewed(self):
        for tag in ("think", "/ANALYSIS", "reasoning"):
            output = []
            parts = ['{"reply":"你好', '<', *tag, '>隐藏内容"}']
            with self.assertRaises(ValueError):
                server.model_stream(frames(*parts), output.append)
            self.assertEqual(output, [{"type": "delta", "text": "你好"}])

    def test_stream_limit(self):
        start = '{"reply":"' + "字" * 1200
        self.assertEqual(server.model_stream(frames(start, '"}'), lambda _: None), start + '"}')
        output = []
        with self.assertRaises(ValueError):
            server.model_stream(frames(start, '多"}'), output.append)
        self.assertEqual("".join(x["text"] for x in output), "字" * 1200)

    def test_bad_inputs_and_compatibility(self):
        for path in ("chat", "chat/stream", "assessment/explain", "school-consultation/query"):
            for length in ("x", "-1", "+2", "1_2"):
                self.assertEqual(post(path, {}, length)[0], 400)
        turns = [{"role": "student", "id": 0, "text": "  \t"}]
        for path in ("chat", "chat/stream"):
            self.assertEqual(post(path, {"turns": turns})[0], 400)
        turns[0]["text"] = "测试"
        with patch.object(server, "configured", return_value=False):
            self.assertEqual(post("chat", {"turns": turns})[0], 502)
            self.assertEqual(post("assessment/explain", {})[0], 503)

    def test_directory_filters(self):
        path = "school-consultation/query"
        for data in ({"filters": {"date": "2026-02-29"}}, {"text": "2026-13-40"}):
            self.assertEqual(post(path, data)[0], 400)
        result = post(path, {"filters": {"name": None, "date": " "}})[1]
        self.assertEqual(len(result["counselors"]), 42)

    def test_shanghai_expiry_preserves_profiles(self):
        midnight = datetime(2026, 12, 18, 16, tzinfo=timezone.utc)
        for data in (school.query(now=midnight), school.model_context(midnight)):
            self.assertTrue(data["schedule_expired"])
            self.assertEqual(len(data["counselors"]), 42)
            self.assertTrue(all(p["intro"] and not p["slots"] and not p["daily_counts"]
                                for p in data["counselors"]))

    def test_unapproved_requests_do_not_open_connection(self):
        approved = "https://example.invalid/api"
        with patch.dict(os.environ, {"LLM_ALLOWED_BASE_URL": approved}), patch.object(server, "build_opener") as opener:
            self.assertTrue(model_settings.allowed_endpoint(approved))
            self.assertTrue(model_settings.allowed_endpoint("http://127.0.0.1:8888"))
            for url in ("http://example.invalid/api", approved + "/other", "https://other.invalid"):
                with self.assertRaises(ValueError):
                    server.request_completion({"base_url": url, "key": "test-only"}, {})
            opener.assert_not_called()

    def test_broken_private_file_disables_model(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "config.json"
            path.write_text("{")
            path.chmod(0o600)
            with patch.object(model_settings, "PRIVATE_CONFIG", path):
                self.assertFalse(server.startup_config()["key"])
                if os.name == "posix":
                    path.write_text('{"key":"test-only"}')
                    path.chmod(0o644)
                    with self.assertRaises(ValueError):
                        model_settings.load_model_config(path, {})
