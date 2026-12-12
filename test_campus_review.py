"""Rehearsal and production permissions, using only fake students and a fake model sink."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json
import os
import threading
import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo

from fastapi import FastAPI

from campus import business, review
from campus.service import Campus
import test_campus_service as auth
from test_campus_records import profile, checkin, score, summary, chat


def choose(**kw):
    return dict({"days": 7, "zone": "Asia/Shanghai", "stats": True,
                 "pieces": [], "assessments": [], "suggest": False}, **kw)


def piece(kind="note", uid="a", **extra):
    return {"kind": kind, "uid": uid * 32, "field": review.FIELDS.get(kind, "concern"), **extra}


class ProjectionTests(unittest.TestCase):
    def test_calendar_same_day_month_boundary_missing_dates_and_unique_tags(self):
        zone = ZoneInfo("Asia/Shanghai")
        now = datetime(2026, 3, 2, 1, tzinfo=zone).timestamp()
        rows = [checkin(uid=str(i), savedAt=int(datetime.fromisoformat(t).replace(tzinfo=zone).timestamp()*1000),
                        tags=["论文实验", "论文实验", "考试测验"]) for i, t in enumerate((
            "2026-02-23T23:59:59", "2026-02-24", "2026-02-24T15:00", "2026-02-26",
            "2026-03-01", "2026-03-01T20:00", "2026-03-02", "2026-03-03"))]
        rows += [{"uid": "old", "date": "2026-03-02"}]
        data = profile(checkins=rows)
        plan = review.prepare(data, choose(), now)
        self.assertEqual(plan["start"], "2026-02-24")
        stats = plan["parts"][0]["stats"]
        self.assertEqual(stats, {"count": 6, "days": 4, "tags": {"论文实验": 6, "考试测验": 6}, "moods": {"平静": 6}})
        self.assertNotIn("savedAt", str(plan["materials"]))
        for days in [14, 30]:
            self.assertEqual(review.prepare(data, choose(days=days), now)["parts"][0]["stats"]["count"], 7)
        self.assertEqual(review.prepare(data, choose(zone="America/New_York"), now)["end"], "2026-03-01")
        with self.assertRaises(ValueError):
            review.prepare(profile(checkins=rows[-1:]), choose(), now)

    def test_redacts_credentials_and_opaque_identifiers_before_numbers(self):
        text = ("保留这一句 账号：Astudent 密码=temporary-token "
                "Authorization: Bearer aaa1111.bb22.c33 abc@example.invalid "
                "李虚构 https://example.invalid/x?q=12345678 0123456789abcdef0123456789abcdef")
        clean = review.redact(text, ["李虚构"])
        self.assertIn("保留这一句", clean)
        for word in ("Astudent", "temporary", "aaa", "bb22", "example.invalid", "李虚构", "abcdef"):
            self.assertNotIn(word, clean)

    def test_boundaries_of_copy_and_method(self):
        data = profile(checkins=[checkin(note="🌱删短")], archive=[summary()])
        now = checkin()["savedAt"] / 1000
        plan = review.prepare(data, choose(stats=False, pieces=[piece(keep=[[0, 1], [2, 3]])]), now)
        self.assertEqual(plan["materials"][0]["text"], "🌱短")
        for invalid in [piece(keep=[[1, 2], [0, 1]]), piece(keep=[[0, 100]]), piece(keep=[[-1, 2]]),
                        piece(keep=[[0, True]]), piece(field="mood"), piece(text="任意自填"),
                        piece("summary", "b", field="text"), piece("method", "b"), piece("note", "b")]:
            with self.subTest(invalid=invalid), self.assertRaises((ValueError, TypeError)):
                review.prepare(data, choose(pieces=[invalid]), now)


class ReviewTests(unittest.TestCase):
    new, choose, post = auth.ServiceTests.new, auth.ServiceTests.choose, auth.ServiceTests.post
    session, headers = auth.ServiceTests.session, auth.ServiceTests.headers
    login, agree = auth.ServiceTests.login, auth.ServiceTests.agree

    def setUp(self):
        auth.ServiceTests.setUp(self)
        self.service = Campus(self.settings, self.db, None)
        self.app = FastAPI()
        self.service.install(self.app)
        self.client = self.new()
        self.login()
        self.agree()
        now = self.now * 1000
        self.data = dict(**profile(
            checkins=[checkin(savedAt=now, note="已选词甲 13800000001 账号:me4", happyMoment="私密晚霞"),
                      checkin(uid="e"*32, savedAt=now-86400000, note="绝不发送乙")],
            archive=[summary(savedAt=now, nextStepHelpful=True, text=summary()["text"]+"（试过，有点用）")],
            assessmentHistory=[score(savedAt=now), score(uid="d"*32, savedAt=now-1000),
                               score(uid="f"*32, savedAt=now, id="gad7", totals=[7], counts=[7])]),
            **chat())
        self.write(self.data)
        self.selection = choose(pieces=[piece()])
        self.sent = []
        self.answer = {"observations": [{"text": "你记下了已选词甲。", "sourceRefs": ["N1"]}]}
        self.mock(patch.object(business, "_receive", side_effect=self.sink))

    def mock(self, context):
        self.addCleanup(context.stop)
        return context.start()

    def enable(self, consent=True):
        if consent:
            self.assertEqual(self.post("/api/model", {"enabled": True,
                             "version": self.session()["modelVersion"]}).status_code, 200)
        self.service.preview = False
        self.mock(patch.dict(os.environ, JWX_CAMPUS_REVIEW="1"))
        self.mock(patch.object(business, "model_enabled", return_value=True))
        self.mock(patch.object(business.model, "MODEL_CONFIG",
                               {"base_url": "https://model.invalid/api", "model": "fixture", "key": "fake-secret"}))

    async def sink(self, config, payload, lines, guard, stream):
        self.sent.append(payload)
        if isinstance(self.answer, Exception):
            raise self.answer
        return json.dumps(self.answer)

    def write(self, data):
        result = self.post("/api/records", {"data": data, "revision": self.session()["revision"]})
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def read(self):
        return self.client.get("/api/records", headers=self.headers(self.session())).json()

    def preview(self, selection=None):
        body = {"selection": selection or self.selection, "revision": self.session()["revision"]}
        result = self.post("/api/review/preview", body)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def generate(self, preview, selection=None, client=None):
        return self.post("/api/review/generate", {"selection": selection or self.selection,
                                                  "ticket": preview["ticket"]}, client)

    def test_remote_review_is_separate_and_recipient_is_bound(self):
        self.enable()
        with patch.dict(os.environ, JWX_CAMPUS_REVIEW="0"):
            self.assertEqual(self.preview()["mode"], "local")
            self.assertFalse(self.session()["reviewAvailable"])
        self.assertTrue(self.session()["reviewAvailable"])
        manifest = self.preview()
        self.assertIn("model.invalid", manifest["recipient"])
        with patch.dict(business.model.MODEL_CONFIG, model="other"):
            self.assertEqual(self.generate(manifest).status_code, 409)
        self.assertFalse(self.sent)

    def test_concurrent_confirms_send_once(self):
        self.enable()
        manifest = self.preview()
        headers = self.headers(self.session())
        body = {"selection": self.selection, "ticket": manifest["ticket"]}
        with ThreadPoolExecutor(max_workers=2) as pool:
            calls = [pool.submit(self.client.post, "/api/review/generate", headers=headers, json=body)
                     for _ in range(2)]
            self.assertEqual(sorted(f.result().status_code for f in calls), [200, 409])
        self.assertEqual(len(self.sent), 1)

    def test_stats_and_same_scale_only_no_model(self):
        self.enable()
        data = self.preview(choose(assessments=["c"*32, "d"*32, "f"*32]))
        self.assertNotIn("ticket", data)
        self.assertEqual(data["mode"], "local")
        stats, phq, gad = data["draft"]["parts"]
        self.assertEqual(stats["stats"]["count"], 2)
        self.assertEqual(phq["refs"][0]["uids"], ["d"*32, "c"*32])
        self.assertEqual(gad["refs"][0]["uids"], ["f"*32])
        self.assertNotIn("totals", str(data))
        self.assertEqual(self.preview(choose(stats=False, assessments=["d"*32]))["mode"], "local")
        self.assertFalse(self.sent)

    def test_preview_and_unconsented_never_send(self):
        result = self.generate(self.preview()).json()
        self.assertEqual(result["draft"]["mode"], "example")
        self.assertNotIn("reviews", self.read())
        self.enable(False)
        self.assertEqual(self.preview()["mode"], "local")
        self.assertFalse(self.sent)

    def test_exact_minimum_payload_and_single_use(self):
        self.enable()
        self.selection["assessments"] = ["c"*32]
        manifest = self.preview()
        self.assertEqual(manifest["mode"], "remote")
        self.assertFalse(self.sent)
        with self.db.tx() as db:
            for row in db.execute("SELECT payload FROM flow WHERE kind LIKE 'review-%'"):
                self.assertNotIn("已选词甲", row[0])
        result = self.generate(manifest)
        self.assertEqual(result.json()["draft"]["mode"], "remote", result.text)
        self.assertEqual(self.generate(manifest).status_code, 409)
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(json.loads(self.sent[0]["messages"][1]["content"]), manifest["materials"])
        body = str(self.sent[0])
        self.assertIn("已选词甲", body)
        for private in ["绝不发送乙", "私密晚霞", "13800000001", "me4", "期末", "按时休息",
                        "phq9", "考试前怎么调整作息", "a"*32, "fake-secret", "savedAt", "uid"]:
            self.assertNotIn(private, body)
        self.selection = choose(stats=False, pieces=[piece("method", "b")])
        self.answer = {"observations": [{"text": "你觉得按时休息有用。", "sourceRefs": ["M1"]}]}
        self.assertEqual(self.generate(self.preview()).json()["draft"]["mode"], "remote")
        self.assertEqual(json.loads(self.sent[-1]["messages"][1]["content"]),
                         [{"ref": "M1", "label": "试过有点用的方法", "text": "按时休息"}])

    def test_other_owner_admin_tamper_and_expiry(self):
        other = self.new()
        self.login("student-b", other)
        self.agree(other)
        manifest = self.preview()
        self.assertEqual(self.generate(manifest, client=other).status_code, 409)
        self.assertEqual(self.post("/api/review/preview", dict(selection=self.selection, revision=0), other).status_code, 400)
        self.assertEqual(self.client.post(auth.ADMIN+"/api/review/preview", json={}).status_code, 404)
        self.assertEqual(self.generate(manifest, choose(pieces=[piece("happy")])).status_code, 409)
        draft = self.generate(self.preview()).json()
        self.assertEqual(self.post("/api/review/save", dict(draft, changes={}), other).status_code, 409)
        draft["draft"]["parts"][0]["refs"][0]["uids"] = ["f"*32]
        self.assertEqual(self.post("/api/review/save", dict(draft, changes={})).status_code, 409)
        old = self.preview()
        self.now += 301
        self.assertEqual(self.generate(old).status_code, 409)
        self.assertFalse(self.sent)

    def test_changed_after_preview_or_before_save(self):
        self.enable()
        manifest = self.preview()
        updated = profile(checkins=[checkin(savedAt=self.now * 1000, note="修改后")])
        self.write(updated)
        self.assertEqual(self.generate(manifest).status_code, 409)
        self.assertFalse(self.sent)
        data = self.preview(choose())
        self.write(self.data)
        self.assertEqual(self.post("/api/review/save", {k:data[k] for k in ("draft", "proof")}|{"changes":{}}).status_code, 409)

    def test_save_idempotency_delete_edit_source_and_clear(self):
        draft = self.generate(self.preview()).json()
        body = dict(draft, changes={"0": None, "1": "我自己写的文字"})
        saved = self.post("/api/review/save", body).json()
        self.assertEqual(saved, self.post("/api/review/save", body).json())
        self.assertTrue(saved["reviews"][0]["parts"][0]["edited"])
        self.assertNotIn("已选词甲", str(saved))
        self.assertEqual(self.read()["reviews"], saved["reviews"])
        self.assertNotIn(review.KEY, self.read()["data"])
        self.assertEqual(self.post("/api/records", {"data": {review.KEY: "[]"}, "revision": 2}).status_code, 400)
        no_chat = profile(**{k:v for k,v in review.profile(self.data).items() if k != "schemaVersion"})
        self.assertEqual(self.write(no_chat)["reviews"], saved["reviews"])
        for replacement in [profile(checkins=[checkin(savedAt=self.now*1000, note="变更")]), profile(checkins=[])]:
            invalid = self.write(replacement)["reviews"][0]
            self.assertTrue(invalid["invalid"])
            self.assertNotIn("parts", invalid)
        response = self.post("/api/review/delete", {"uid": saved["uid"], "revision": self.session()["revision"]})
        self.assertEqual(response.json()["reviews"], [])
        self.write(self.data)
        self.post("/api/review/save", dict(self.generate(self.preview()).json(), changes={}))
        self.assertIn("reviews", self.read())
        self.write(profile(joined=True))
        self.assertNotIn("reviews", self.read())

    def test_fallback_does_not_echo_invalid_answer(self):
        self.enable()
        for answer in [TimeoutError(), None, {}, {"observations": []},
                       {"observations": [{"text": "不应显示", "sourceRefs": []}]},
                       {"observations": [{"text": "不应显示", "sourceRefs": ["S9"]}]},
                       {"observations": [{"text": "打卡了99次", "sourceRefs": ["N1"]}]},
                       {"observations": [{"text": "你有高风险", "sourceRefs": ["N1"]}]},
                       {"observations": [{"text": "你越来越开心", "sourceRefs": ["N1"]}]}]:
            self.answer = answer
            result = self.generate(self.preview()).json()["draft"]
            self.assertEqual(result["mode"], "fallback")
            self.assertEqual([p["kind"] for p in result["parts"]], ["stats", "quote"])
            self.assertNotIn("不应显示", str(result))
        self.assertEqual(len(self.sent), 9)

    def test_onetime_selection_and_program_quotes(self):
        self.enable()
        self.selection = choose(stats=False, suggest=True, pieces=[
            piece("summary", "b"), piece("happy"), piece(keep=[[0, 4]])])
        self.answer = {"observations": [{"text": "你提到期末。", "sourceRefs": ["S1"]}],
                       "suggestion": {"text": "愿意写下期末想完成的事吗？", "sourceRefs": ["S1"]}}
        preview = self.preview()
        self.assertEqual([m["text"] for m in preview["materials"]], ["期末", "私密晚霞", "已选词甲"])
        draft = self.generate(preview).json()["draft"]
        self.assertEqual([p["kind"] for p in draft["parts"]], ["observation", "quote", "quote", "suggestion"])
        self.assertNotIn("私密晚霞", str(draft))
        self.assertNotIn("按时休息", str(self.sent))
        self.selection["suggest"] = False
        self.assertEqual(self.generate(self.preview()).json()["draft"]["mode"], "fallback")

    def test_withdrawal_stops_waiting_and_rejects_late_result(self):
        self.enable()
        start, stopped = threading.Event(), threading.Event()

        async def slow(*args):
            start.set()
            try:
                await asyncio.sleep(5)
            finally:
                stopped.set()

        self.mock(patch.object(business, "_receive", side_effect=slow))
        manifest = self.preview()
        with ThreadPoolExecutor() as pool:
            task = pool.submit(self.generate, manifest)
            self.assertTrue(start.wait(8))
            self.assertEqual(self.post("/api/model", {"enabled": False,
                             "version": self.session()["modelVersion"]}).status_code, 200)
            response = task.result(timeout=4)
            self.assertEqual(response.status_code, 409)
            self.assertTrue(stopped.wait(2))
            self.assertNotIn("reviews", self.read())


    def test_logout_aborts_inflight_generation(self):
        self.enable()
        started, stopped = threading.Event(), threading.Event()

        async def slow(*args):
            started.set()
            try:
                await asyncio.sleep(5)
            finally:
                stopped.set()

        self.mock(patch.object(business, "_receive", side_effect=slow))
        manifest = self.preview()
        with ThreadPoolExecutor() as pool:
            task = pool.submit(self.generate, manifest)
            self.assertTrue(started.wait(8))
            self.assertEqual(self.post("/auth/logout", {}).status_code, 200)
            self.assertEqual(task.result(timeout=4).status_code, 409)
            self.assertTrue(stopped.wait(2))
        self.service.preview = True  # Use the synthetic identity provider again.
        self.login()
        self.assertNotIn("reviews", self.read())
