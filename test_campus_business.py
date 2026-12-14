"""Campus-only API tests with a fake model sink and synthetic directory."""
import asyncio
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from campus import business as api


def turn(text, index=1, role="student"):
    return {"id": index, "role": role, "text": text}


class BusinessTests(unittest.TestCase):
    def setUp(self):
        self.app = FastAPI()
        self.active = self.core = self.consent = True
        self.payloads = []
        self.grants = []

        def authorize(req, *, model=False):
            self.grants.append(model)
            if not self.active or not self.core or model and not self.consent:
                raise HTTPException(403, "未授权")
            return lambda: self.active and self.core and (not model or self.consent)

        api.install(self.app, authorize)
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.policy = Path(self.directory.name) / "policy.json"
        self.mock(patch.dict(os.environ, {
            "JWX_CAMPUS_MODEL": "1", "JWX_CAMPUS_FORWARD_POLICY": str(self.policy),
            "JWX_CAMPUS_DIRECTORY": "approved", "JWX_CAMPUS_AI_GUIDES": "1",
            "LLM_BASE_URL": "https://model.invalid/api", "LLM_ALLOWED_BASE_URL": "https://model.invalid/api",
            "LLM_API_KEY": "fixture-credential"
        }))
        self.mock(patch.object(api.model, "MODEL_CONFIG",
                               {"key": "fixture-credential", "base_url": "https://model.invalid/api", "model": "test"}))
        self.mock(patch.object(api.model, "run_support_workflow", side_effect=lambda work: work()))
        self.mock(patch.object(api.school, "catalog",
                               return_value={"counselors": [{"name": "示例甲"}, {"name": "示例乙"}]}))
        self.mock(patch.object(api.school, "model_context", return_value={
            "calendar": {}, "current_date": "2026-12-12", "schedule_expired": True, "available": True,
            "live": False, "counselors": [{
                "name": name, "intro": "仅显示示例", "expertise": "压力", "campuses": [],
                "modes": [], "daily_counts": [],
                "slots": [["2026-12-12", "10:00", "11:00", "西区", "示例乙 13800000001"]],
                "extra": "private-metadata"
            } for name in ["示例甲", "示例乙"]]
        }))
        self.remote = Mock(side_effect=self.receive)
        self.transport = patch.object(api, "_transport", return_value=self.remote)
        self.mock(self.transport)

    def mock(self, p):
        result = p.start()
        self.addCleanup(p.stop)
        return result

    def receive(self, config, payload, emit=None, **kwargs):
        self.payloads.append(payload)
        if emit:
            emit({"type": "delta", "text": "仅测试"})
        facts = [{"text": "仅测试", "sources": [1]}, {"text": "", "sources": []}, {"text": "", "sources": []}]
        return json.dumps({"reply": "仅测试", "facts": facts})

    def write_policy(self, revoked=False):
        def grant(value):
            return {"value": value, "expires": 3000000000, "forward": True, "revoked": revoked}
        self.policy.write_text(json.dumps({
            "contacts": [grant("021-00000001"), grant("service@example.invalid"),
                         {**grant("expired@example.invalid"), "expires": 1},
                         {**grant("display@example.invalid"), "forward": False}],
            "counselors": [grant("示例甲")]
        }), encoding="utf-8")

    def chat(self, text="你好", stream=False):
        return self.client.post("/api/chat" + ("/stream" if stream else ""), json={"turns": [turn(text)]})

    def test_projection_turn_cap_and_revocable_exact_grants(self):
        self.write_policy()
        private = ["123456789012", "T12345", "11111120010101123X", "13800000001",
                   "other@example.invalid", "expired@example.invalid", "display@example.invalid",
                   "021-0000000100", "altservice@example.invalid", "示例乙"]
        approved = ["021-00000001", "service@example.invalid", "示例甲"]
        mixed = "，".join(private + approved) + "老师下周四排班。小树想看看"
        body = {"turns": [{**turn("窗口外", 0), "role": "assistant"}] +
                [turn(mixed, 20 + i, "assistant" if i % 2 else "student") for i in range(15)] +
                [{**turn(mixed, 50), "student_id": "private-student"}],
                "summary": mixed, "account": "private-account"}
        result = self.client.post("/api/chat", json=body)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["facts"][0]["sources"], [20])
        seen = json.loads(self.payloads[-1]["messages"][1]["content"])
        self.assertEqual(len(seen["conversation"]), 16)
        self.assertEqual(len(seen["school_consultation"]["counselors"]), 1)
        self.assertEqual(seen["school_consultation"]["counselors"][0]["slots"][0][:3],
                         ["2026-12-12", "10:00", "11:00"])
        self.assertIn("小树", seen["conversation"][-1]["summary"])
        for source in (seen["conversation"][0]["text"], seen["conversation"][1]["text"],
                       seen["conversation"][-1]["summary"]):
            for contact in approved + ["下周四排班"]:
                self.assertIn(contact, source)
        string = json.dumps(self.payloads[-1], ensure_ascii=False)
        for text in private + ["窗口外", "private-", "fixture-credential"]:
            self.assertNotIn(text, string)
        self.write_policy(revoked=True)
        self.client.post("/api/chat", json=body)
        string = json.dumps(self.payloads[-1], ensure_ascii=False)
        for text in approved:
            self.assertNotIn(text, string)
        self.assertEqual(body["summary"], mixed)
        self.policy.write_text("{", encoding="utf-8")
        self.chat(mixed)
        self.assertNotIn("example.invalid", json.dumps(self.payloads[-1]))
        self.policy.write_text('{"contacts":[{"value":"desk@example.invalid","expires":3000000000,'
                               '"forward":false,"forward":true}]}', encoding="utf-8")
        self.assertEqual(api._allowed(), (set(), set()))

    def test_display_only_and_failure_closed(self):
        self.write_policy()
        os.environ["JWX_CAMPUS_DIRECTORY"] = "closed"
        self.assertEqual(self.client.get("/api/school-consultation").status_code, 503)
        self.assertEqual(self.chat("示例甲老师学业压力").status_code, 200)
        self.assertNotIn("示例甲", json.dumps(self.payloads[-1], ensure_ascii=False))
        with patch.object(api, "redact", side_effect=RuntimeError("never-return-me")):
            for stream in (False, True):
                response = self.chat("试试看", stream)
                self.assertEqual(response.json()["error"], api.PRIVATE_ERROR)
                self.assertIn("no-store", response.headers["cache-control"])
            self.assertEqual(len(self.payloads), 1)
            self.assertTrue(self.chat("我现在可能伤害自己").json()["hotline"])
        self.assertEqual(len(self.payloads), 1)

    def test_local_schedule_is_attached_only_for_display_and_not_sent_to_model(self):
        card = {"period": "2026-12-14 至 2026-12-20", "note": "仅在站内展示", "total": 1,
                "counselors": [{"name": "示例乙", "description": "私有示例方向",
                                "source_url": "https://cps.sjtu.edu.cn/#/student/example",
                                "slot": {"date": "2026-12-17", "start": "11:20", "end": "12:00", "campus": "示例校区"}}]}
        self.remote.side_effect = None
        self.remote.return_value = json.dumps({"reply": "请看下方的参考信息。", "action": "slots"})
        with patch.object(api.school, "chat_matches", return_value=card) as lookup:
            for stream in (False, True):
                res = self.chat("示例乙老师下周有号吗？", stream)
                result = json.loads(list(res.iter_lines())[-1])["result"] if stream else res.json()
                self.assertEqual(result["tool"]["matches"], card)
                self.assertEqual(result["reply"], "请看下方的参考信息。")
                payload = self.remote.call_args.args[1]
                context = json.loads(payload["messages"][1]["content"])["school_consultation"]
                self.assertTrue(context["local_lookup"])
                self.assertNotIn("available", context)
                self.assertNotIn("counselors", context)
                wire = json.dumps(payload, ensure_ascii=False)
                for forbidden in ("示例乙", "示例校区", "私有示例方向", "11:20", "/student/example"):
                    self.assertNotIn(forbidden, wire)
            self.assertEqual(lookup.call_count, 2)
            with patch.dict(os.environ, JWX_CAMPUS_DIRECTORY="off"):
                self.assertNotIn("matches", self.chat("哪些老师下周有空？").json()["tool"])
            self.assertIsNone(self.chat("我现在可能伤害自己，哪些老师有空？").json()["tool"])
            self.assertEqual(lookup.call_count, 2)

    def test_contact_tokens_and_mixed_identifiers(self):
        phone, mail = "021-00000001", "desk@example.invalid"
        private = ("021-000000011", "121021-00000001", "021-00000001-1234",
                   "newdesk@example.invalid", "desk@example.invalid.org", "学号A000001",
                   "１３８０００００００１", "13 800 000 001", "138\u200b00000001")
        for value in private:
            cleaned = api.redact(value, {phone, mail}, [])
            self.assertNotIn(phone, cleaned)
            self.assertNotIn(mail, cleaned)
            self.assertNotRegex(cleaned, r"\d|@")
        self.assertEqual(api.redact(phone + " 13800000001", {phone}, []), phone + " [号码]")
        self.assertIn("下周四", api.redact("下周四", set(), []))

    def test_offline_consent_and_urgent(self):
        self.core = False
        for path in ("/api/school-consultation", "/api/school-consultation/query",
                     "/api/chat", "/api/chat/stream", "/api/assessment/explain"):
            method = self.client.get if path.endswith("consultation") else self.client.post
            self.assertEqual(method(path).status_code, 403)
        self.core = True
        self.consent = False
        self.assertEqual(self.chat().status_code, 403)
        self.assertEqual(self.chat(stream=True).status_code, 403)
        os.environ.pop("JWX_CAMPUS_MODEL")
        self.assertFalse(api.model_enabled())
        for stream in (False, True):
            response = self.chat("我现在无法保证自己的安全", stream)
            self.assertEqual(response.status_code, 200)
            item = response.json()
            self.assertTrue((item["result"] if stream else item)["hotline"])
        self.consent = True
        self.assertEqual(self.chat().status_code, 502)
        self.assertEqual(self.chat(stream=True).json()["type"], "error")
        self.assertEqual(self.client.post("/api/assessment/explain", json={}).status_code, 503)
        self.remote.assert_not_called()

    def test_preview_never_sends_or_uses_a_real_schedule(self):
        self.app.state.preview = True
        self.assertEqual(self.chat().status_code, 502)
        self.assertEqual(self.client.post("/api/assessment/explain", json={}).status_code, 503)
        self.remote.assert_not_called()
        with patch.object(api.school, "query") as query:
            result = self.client.get("/api/school-consultation").json()
            self.assertFalse(result["live"])
            self.assertEqual(len(result["counselors"]), 2)
            response = self.client.post("/api/school-consultation/query", json={"filters": {"topic": "压力"}})
            self.assertEqual(len(response.json()["counselors"]), 1)
            query.assert_not_called()
        self.assertEqual(self.client.post("/api/guide", json={}).status_code, 404)

    def test_body_contract_and_gated_guide(self):
        for data in ({"turns": [turn("  ")]}, {"turns": [turn("a"), turn("a")]},
                     {"turns": [turn("你好", role="system")]}, {"turns": [turn("测" * 1201)]}):
            self.assertEqual(self.client.post("/api/chat", json=data).status_code, 400)
        for bad in (b"[" * 2000, b"\xff", b" " * 128001):
            self.assertEqual(self.client.post("/api/chat", content=bad,
                                              headers={"Content-Type": "application/json"}).status_code, 400)
        self.assertEqual(self.client.post("/api/assessment/explain", json={"answers": []}).status_code, 400)
        self.assertEqual(self.client.post("/api/school-consultation/query", json={"filters": {"owner": "fake"}}).status_code, 400)
        self.remote.assert_not_called()
        self.remote.side_effect = lambda *_args, **_kw: json.dumps({k: "示例" for k in api.model.ASSESSMENT_GUIDES})
        self.assertEqual(self.client.post("/api/assessment/explain", json={}).status_code, 200)
        self.assertEqual(json.loads(self.remote.call_args.args[1]["messages"][1]["content"]), api.model.ASSESSMENT_GUIDES)
        os.environ.pop("JWX_CAMPUS_AI_GUIDES")
        self.assertEqual(self.client.post("/api/assessment/explain", json={}).status_code, 503)
        self.assertEqual(self.remote.call_count, 1)

    def test_guides_retry_numbered_answer_without_guessing_or_forwarding_it(self):
        numbered = json.dumps({str(i): "ambiguous" for i in range(1, 6)})
        expected = {key: "guide-" + key for key in api.model.ASSESSMENT_GUIDES}
        self.remote.side_effect = [numbered, "```json\n" + json.dumps(expected) + "\n```"]
        response = self.client.post("/api/assessment/explain", json={})
        self.assertEqual(response.json(), {"explanations": expected})
        self.assertEqual(self.remote.call_count, 2)
        for call in self.remote.call_args_list:
            messages = call.args[1]["messages"]
            self.assertEqual(len(messages), 2)
            self.assertEqual(json.loads(messages[1]["content"]), api.model.ASSESSMENT_GUIDES)
            self.assertNotIn("ambiguous", messages[0]["content"])
            for key in expected:
                self.assertIn(key, messages[0]["content"])

    def test_guides_reject_persistent_format_errors_and_do_not_retry_transport(self):
        self.remote.side_effect = ["```", '{"1":"ambiguous"}']
        self.assertEqual(self.client.post("/api/assessment/explain", json={}).status_code, 502)
        self.assertEqual(self.remote.call_count, 2)
        self.remote.reset_mock()
        self.remote.side_effect = ValueError("connection cancelled")
        self.assertEqual(self.client.post("/api/assessment/explain", json={}).status_code, 502)
        self.assertEqual(self.remote.call_count, 1)

    def test_stream_and_revocation(self):
        resp = self.chat(stream=True)
        self.assertEqual([json.loads(line)["type"] for line in resp.iter_lines()], ["delta", "final"])

        def revoke(*args, **kw):
            self.consent = False
            return self.receive(*args, **kw)

        self.remote.side_effect = revoke
        resp = self.chat(stream=True)
        frames = [json.loads(line) for line in resp.iter_lines()]
        self.assertEqual(frames, [{"type": "error", "error": api.ENDED}])
        self.assertNotIn("仅测试", resp.text)
        self.consent = True

        def revoke_early(work):
            self.active = False
            return work()
        with patch.object(api.model, "run_support_workflow", side_effect=revoke_early):
            self.assertEqual(self.chat().status_code, 401)
        self.assertEqual(self.remote.call_count, 2)

    def test_flash_stream_is_non_thinking_and_stays_on_the_official_endpoint(self):
        self.transport.stop()
        base = "https://api.deepseek.com"
        seen = []

        async def sink(req):
            seen.append((str(req.url), json.loads(req.content)))
            chunk = json.dumps({"choices": [{"delta": {"content": '{"reply":"你好"}'}}]})
            return httpx.Response(200, text="data: " + chunk + "\n\ndata: [DONE]\n",
                                  headers={"content-type": "text/event-stream"})

        client = httpx.AsyncClient
        with patch.dict(os.environ, LLM_BASE_URL=base, LLM_ALLOWED_BASE_URL=base), \
             patch.dict(api.model.MODEL_CONFIG, base_url=base, model="deepseek-flash"), \
             patch.object(api.httpx, "AsyncClient",
                          side_effect=lambda **kw: client(transport=httpx.MockTransport(sink), **kw)):
            frames = [json.loads(line) for line in self.chat(stream=True).iter_lines()]
            self.assertEqual(frames[-1]["result"]["reply"], "你好")
        self.assertEqual(len(seen), 1)
        endpoint, payload = seen[0]
        self.assertEqual(endpoint, base + "/chat/completions")
        self.assertTrue(payload["stream"])
        self.assertEqual(payload["model"], "deepseek-flash")
        self.assertEqual(payload["thinking"], {"type":"disabled"})

    def test_transport_cancels_before_first_byte_and_closes_stream(self):
        self.transport.stop()
        cancelled, seen = [], []

        async def sink(req):
            seen.append(json.loads(req.content))
            if len(seen) == 1:
                text = json.dumps({"reply": "示例回复"})
                chunk = json.dumps({"choices": [{"delta": {"content": text}}]})
                return httpx.Response(200, text="data: " + chunk + "\n\ndata: [DONE]\n",
                                      headers={"content-type": "text/event-stream"})
            if len(seen) == 2:
                return httpx.Response(200, json={"choices": [{"message": {"content": '{"reply":"示例"}'}}]})
            self.consent = False
            try:
                await asyncio.sleep(5)
            except asyncio.CancelledError:
                cancelled.append(True)
                raise
            raise AssertionError("Upstream not cancelled")

        client = httpx.AsyncClient
        with patch.object(api.httpx, "AsyncClient",
                          side_effect=lambda **kw: client(transport=httpx.MockTransport(sink), **kw)):
            stream = self.chat(stream=True)
            self.assertEqual([json.loads(line)["type"] for line in stream.iter_lines()], ["delta", "final"])
            self.assertEqual(self.chat().json()["reply"], "示例")
            self.assertEqual(self.chat("联系 desk@example.invalid").status_code, 401)
            self.assertNotIn("desk@example.invalid", json.dumps(seen))
            self.assertEqual(cancelled, [True])

    def test_slow_stream_rechecks_consent_while_no_bytes_arrive(self):
        self.transport.stop()
        closed = []
        owner = self

        class EventStream(httpx.AsyncByteStream):
            async def __aiter__(self):
                frame = {"choices": [{"delta": {"content": '{"reply":"首段'}}]}
                yield ("data: " + json.dumps(frame) + "\n\n").encode()
                await asyncio.sleep(.1)
                owner.consent = False
                await asyncio.sleep(5)
                raise AssertionError("A revoked stream kept reading")

            async def aclose(self):
                closed.append(True)

        async def sink(req):
            return httpx.Response(200, stream=EventStream(), headers={"content-type": "text/event-stream"})

        client = httpx.AsyncClient
        with patch.object(api.httpx, "AsyncClient",
                          side_effect=lambda **kw: client(transport=httpx.MockTransport(sink), **kw)):
            frames = [json.loads(line) for line in self.chat(stream=True).iter_lines()]
        self.assertEqual(frames[-1], {"type": "error", "error": api.ENDED})
        self.assertEqual([e["type"] for e in frames], ["delta", "error"])
        self.assertEqual(closed, [True])


if __name__ == "__main__":
    unittest.main()
