"""Exercise the independent application boundary without a remote provider."""
import json
import os
from unittest import TestCase
from unittest.mock import AsyncMock, patch

from campus import business, reflection, records
import test_member_auth as auth
from test_campus_records import chat, checkin, profile


class StudioTests(TestCase):
    setUp = auth.MemberTests.setUp
    new, enter, session = auth.MemberTests.new, auth.MemberTests.enter, auth.MemberTests.session
    post, agree, headers = auth.MemberTests.post, auth.MemberTests.agree, auth.MemberTests.headers

    def test_device_is_scoped_to_account_and_consent_generation(self):
        self.assertNotIn("deviceKey", self.enter())
        key = self.agree()["deviceKey"]
        self.assertEqual(len(key), 64)
        self.assertEqual(self.session()["deviceKey"], key)
        shell = self.client.get("/space").text
        for name in ("device", "reading", "wellbeing", "studio", "space"):
            self.assertEqual(shell.count(f'src="/assets/{name}.js"'), 1)
            self.assertEqual(self.client.get(f"/assets/{name}.js").status_code, 200)
        self.assertNotIn(key, shell)
        self.assertEqual(self.post("/api/withdraw", {"confirm": True}).status_code, 200)
        self.assertNotIn("deviceKey", self.session())
        self.assertNotEqual(key, self.agree()["deviceKey"])
        self.assertEqual(self.post("/auth/logout", {}).status_code, 200)
        self.assertNotIn("deviceKey", self.enter("login", dict(auth.USER, shared=True)))

    def test_guest_key_survives_reentry_but_not_shared_mode_or_new_browser(self):
        self.enter("guest", {})
        key = self.agree()["deviceKey"]
        self.enter("guest", {"shared": True})
        self.assertNotIn("deviceKey", self.agree())
        self.enter("guest", {})
        self.assertEqual(key, self.agree()["deviceKey"])
        other = self.new()
        self.enter("guest", {}, other)
        self.assertNotEqual(key, self.agree(other)["deviceKey"])
        self.assertEqual(self.post("/auth/guest", {"shared": 1}).status_code, 400)

    def test_legacy_and_seven_level_records(self):
        records.validate(chat(archived=True))
        records.validate(profile(checkins=[checkin()]))
        item = checkin(mode="day", level=7, custom="小组会", emotions=["自豪", "幸福"])
        records.validate(profile(checkins=[item]))
        for changes in ({"mode": "week"}, {"custom": "a"*33}, {"level": 8},
                        {"emotions": ["焦虑"]}, {"image": "data:..."}, {"level": True}):
            with self.assertRaises(ValueError):
                records.validate(profile(checkins=[dict(item, **changes)]))
        with self.assertRaises(ValueError):
            records.validate(chat(archived=1))

    def test_report_projections_guard_and_reference_validation(self):
        rows = [{"day": 0, "kind": "moment", "text": "收到了邮件 test@example.org"},
                {"day": 1, "kind": "score", "text": "GAD-7 6/21"}]
        data = dict(days=7, rows=rows, scope=["moment", "score"], authorized=True)
        result = {k: dict(text="合成段落", refs=[0, 1]) for k in reflection.SECTIONS}
        send = AsyncMock(return_value=json.dumps(result))
        with patch.object(business, "model_enabled", return_value=True), \
                patch.dict(os.environ, JWX_CAMPUS_REVIEW="1"), patch.object(business, "_receive", send):
            self.enter("guest", {})
            ctx = self.agree()
            self.assertEqual(self.post("/api/reflection", data).status_code, 403)
            self.assertEqual(self.post("/api/title", {"text": "模拟提问"}).status_code, 403)
            self.assertEqual(self.post("/api/model", {"enabled": True, "version": ctx["modelVersion"]}).status_code, 200)
            for change in (dict(scope=["score"]), dict(authorized=False), dict(days=31),
                           dict(rows=rows[:1]), dict(rows=[rows[0], dict(rows[1], day=7)]),
                           dict(rows=[rows[0], dict(rows[1], day=0)]), dict(photo="private")):
                self.assertEqual(self.post("/api/reflection", dict(data, **change)).status_code, 400)
            send.assert_not_called()
            response = self.post("/api/reflection", data)
            self.assertEqual(response.json(), {"sections": result})
            submitted = send.call_args.args[1]["messages"][-1]["content"]
            self.assertNotIn("test@example.org", submitted)
            self.assertNotIn("deviceKey", submitted)
            self.assertIn("GAD-7", submitted)
            for bad in ([-1], [True], [2], []):
                result["next"]["refs"] = bad
                send.return_value = json.dumps(result)
                self.assertEqual(self.post("/api/reflection", data).status_code, 502)
            send.return_value = '{"title":"短"}'
            self.assertEqual(self.post("/api/title", {"text":"模拟提问"}).status_code, 502)
            send.return_value = '{"title":"复习节奏与睡眠"}'
            self.assertEqual(self.post("/api/title", {"text":"模拟提问"}).json()["title"], "复习节奏与睡眠")
            with self.store.tx() as db:
                self.assertFalse(db.execute("SELECT 1 FROM vault.personal").fetchone())
