import importlib.util
import json
import unittest
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
from unittest.mock import patch

import school_consultation as school

NOW = datetime(2026, 12, 11, 12, tzinfo=ZoneInfo('Asia/Shanghai'))


class SchoolConsultationTests(unittest.TestCase):
    def matches(self, *texts, now=NOW):
        return school.chat_matches([{"role": "student", "text": t} for t in texts], now)

    def test_chat_next_week_is_bounded_by_real_coverage(self):
        text = "你看看哪些老师下周有空？推荐几个老师吧"
        result = self.matches(text, now=NOW.replace(day=13))
        self.assertEqual(result["period"], "2026-12-14 至 2026-12-20")
        self.assertEqual(result["total"], 30)
        self.assertIn("12/19、12/20", result["note"])
        self.assertEqual(len(result["counselors"]), 3)
        self.assertEqual(len({p["name"] for p in result["counselors"]}), 3)
        people = {p["name"]: p for p in school.catalog()["counselors"]}
        for p in result["counselors"]:
            self.assertEqual(set(p), {"name", "description", "source_url", "slot"})
            self.assertNotIn("官网未单列", p["description"])
            if p["description"].startswith("简介 · "):
                self.assertIn(p["description"].removeprefix("简介 · ").rstrip("…"), people[p["name"]]["intro"])
            self.assertEqual(p["slot"]["date"], "2026-12-14")
            self.assertTrue(any(p["slot"].items() <= s.items() for s in people[p["name"]]["slots"]))
        # The same query on Monday must not recycle the previous week's slots.
        future = self.matches(text, now=NOW.replace(day=14))
        self.assertEqual(future["counselors"], [])
        self.assertIn("未覆盖", future["note"])
        self.assertNotIn("没有号", future["note"])

    def test_followup_date_campus_and_topic(self):
        query = "想找擅长学业压力的老师，推荐几位吧"
        result = self.matches(query, "那下周四呢？", "闵行校区呢？")
        self.assertEqual(result["period"], "2026-12-17")
        self.assertTrue(result["total"])
        eligible = {p["name"] for p in school.query(query, now=NOW)["counselors"]}
        for p in result["counselors"]:
            self.assertIn(p["name"], eligible)
            self.assertEqual(p["slot"]["campus"], "闵行校区")
            self.assertEqual(p["slot"]["date"], "2026-12-17")
        self.assertEqual(self.matches(query, "那下周末呢？")["total"], 0)
        self.assertEqual(self.matches("任芳旻老师下周有空吗", "那下周二呢")["total"], 1)
        evening = self.matches("下个星期哪些老师有空？", "晚上呢？")
        self.assertTrue(evening["total"])
        self.assertTrue(all(row["slot"]["start"] >= "18:00" for row in evening["counselors"]))

    def test_expired_profile_is_not_a_live_slot(self):
        expired = NOW.replace(day=22)
        result = self.matches("想看任芳旻老师的资料", now=expired)
        self.assertIn("过期", result["note"])
        self.assertIsNone(result["counselors"][0]["slot"])
        self.assertEqual(self.matches("周四有号吗", now=expired)["counselors"], [])
        self.assertIn("核对日期", self.matches("老师2026-13-01有空吗")["note"])
        self.assertEqual(self.matches("下周线上有哪些老师有空")["total"], 0)

    def test_no_unrequested_directory_or_stale_context(self):
        for text in ("学校心理咨询怎么预约？", "我不想找老师，先不推荐了", "团辅还有号吗？",
                     "我最近压力大", "我的导师推荐我换个方向"):
            self.assertIsNone(self.matches(text))
        self.assertIsNone(self.matches("哪些老师下周有空", "先不聊这个了", "那周四呢"))

    def test_snapshot_is_never_live(self):
        result = school.query(now=NOW)
        self.assertFalse(result['live'])
        self.assertEqual(len(result['counselors']), 42)
        self.assertIn('非实时', result['reply'])
        self.assertIn('进入学校预约平台', result['reply'])
        self.assertIn('交我办', result['reply'])
        self.assertTrue(result['directory_complete'])

    def test_named_teacher_and_exact_time(self):
        result = school.query('任芳旻老师的资料和可约时间', now=NOW)
        self.assertEqual([p['name'] for p in result['counselors']], ['任芳旻'])
        self.assertIn('09:40—10:30', result['reply'])
        self.assertIn('当前余号未核验', result['reply'])

    def test_weekday_does_not_invent_availability(self):
        result = school.query('周四有号吗', now=NOW)
        self.assertEqual(result['filters']['date'], '2026-12-17')
        self.assertIn('老师当日合计', result['reply'])
        self.assertIn('当前余号未核验', result['reply'])

    def test_date_followup_preserves_teacher(self):
        result = school.query('下周五呢', {'name': '卜婷'}, now=NOW)
        self.assertEqual(result['filters']['date'], '2026-12-18')
        self.assertEqual(len(result['counselors']), 1)
        self.assertIn('采集时剩余 5 个', result['reply'])

    def test_missing_date_is_unknown_not_zero(self):
        result = school.query('2027-01-01有号吗', now=NOW)
        self.assertIn('未覆盖', result['reply'])
        self.assertNotIn('剩余 0', result['reply'])

    def test_directory_date_and_campus_only_show_matching_future_slots(self):
        filters = {'date': '2026-12-17', 'campus': '闵行校区'}
        result = school.query(filters=filters, now=NOW)
        matches = self.matches('12月17日闵行校区哪些老师有空？')
        self.assertEqual(len(result['counselors']), 5)
        self.assertEqual(len(result['counselors']), matches['total'])
        self.assertEqual(result['directory_total'], 42)
        self.assertEqual(result['schedule_note'], '')
        for teacher in result['counselors']:
            self.assertTrue(teacher['slots'])
            for slot in teacher['slots']:
                self.assertEqual(slot['date'], filters['date'])
                self.assertEqual(slot['campus'], filters['campus'])
        self.assertEqual(len(school.query(now=NOW)['counselors']), 42)

    def test_directory_uncovered_day_elapsed_slots_and_expired_schedule(self):
        for date, now, phrase in [('2026-12-19', NOW, '未覆盖'),
                                  ('2026-12-17', NOW.replace(day=17, hour=20), '暂无'),
                                  ('2026-12-21', NOW.replace(day=20), '过期')]:
            with self.subTest(date=date):
                result = school.query(filters={'date': date}, now=now)
                self.assertEqual(result['counselors'], [])
                self.assertEqual(result['directory_total'], 42)
                self.assertIn(phrase, result['schedule_note'])
                self.assertIn(result['schedule_note'], result['reply'])
        # A name search still has to find the teacher after the schedule expires.
        profile = school.query(filters={'name': '任芳旻'}, now=NOW.replace(day=20))
        self.assertEqual([p['name'] for p in profile['counselors']], ['任芳旻'])
        self.assertEqual(profile['counselors'][0]['slots'], [])

    def test_directory_ignores_full_slot_and_counts_profiles_without_metadata(self):
        data = school.catalog()
        data.pop('directory_total', None)
        for teacher in data['counselors']:
            for slot in teacher['slots']:
                if slot['date'] == '2026-12-17':
                    slot['remaining'] = 0
        with patch.object(school, 'catalog', return_value=data):
            result = school.query(filters={'date': '2026-12-17'}, now=NOW)
        self.assertEqual(result['counselors'], [])
        self.assertEqual(result['directory_total'], 42)
        self.assertIn('暂无', result['schedule_note'])

    def test_unknown_mode_and_campus_are_not_inferred(self):
        result = school.query('线上心理咨询', now=NOW)
        self.assertEqual(result['available_modes'], [])
        self.assertEqual(result['counselors'], [])
        self.assertIn('不代表', result['reply'])
        self.assertEqual(result['filter_options']['modes'], [])
        self.assertEqual(result['unverified_counts']['mode'], 42)
        self.assertIn('尚未核验线上或线下', result['notice'])
        result = school.query(filters={'campus':'闵行校区'}, now=NOW)
        self.assertIn('任芳旻', [p['name'] for p in result['counselors']])
        self.assertTrue(all(s['campus']=='闵行校区' for p in result['counselors'] for s in p['slots']))

    def test_mode_capabilities_describe_the_whole_directory_after_filtering(self):
        data = school.catalog()
        people = [{**person, 'name': '合成' + str(index), 'modes': mode}
                  for index, (person, mode) in enumerate(zip(data['counselors'], [['线上'], ['线下'], []]))]
        with patch.object(school, 'catalog', return_value={**data, 'counselors': people}):
            result = school.query(filters={'name': '合成0', 'mode': '线上'}, now=NOW)
            self.assertEqual([p['name'] for p in result['counselors']], ['合成0'])
            self.assertEqual(result['directory_total'], 3)
            self.assertEqual(set(result['filter_options']['modes']), {'线上', '线下'})
            self.assertEqual(result['unverified_counts']['mode'], 1)

    def test_default_and_invalid_date_keep_filter_capabilities(self):
        self.assertEqual(len(school.query(now=NOW)['counselors']), 42)
        result = school.query(filters={'date': '2026-13-01'}, now=NOW)
        self.assertTrue(result['invalid_date'])
        self.assertEqual(result['directory_total'], 42)
        self.assertEqual(result['filter_options']['modes'], [])

    def test_topic_filter(self):
        result = school.query('哪些咨询师擅长考试压力', now=NOW)
        self.assertTrue({'任芳旻','卜婷'}.issubset({p['name'] for p in result['counselors']}))

    def test_notes_are_account_specific(self):
        self.assertIn('你自己的账号提示', school.query('预约需要先测评吗', now=NOW)['reply'])

    def test_decline_is_not_routed(self):
        self.assertFalse(school.is_consultation_query('我暂不预约'))
        self.assertFalse(school.is_consultation_query('今天学习很累'))

    def test_snapshot_has_no_credentials_or_private_contacts(self):
        content = school.DATA_PATH.read_text()
        for forbidden in ('mobile', 'cookie', 'token', 'QQ', 'api/table'):
            self.assertNotIn(forbidden, content)
        for p in school.catalog()['counselors']:
            self.assertTrue(p['source_url'].startswith('https://cps.sjtu.edu.cn/#/student/counselor?uid='))

    def test_expired_dates_not_offered_as_upcoming(self):
        result = school.query(now=datetime(2027,1,1,tzinfo=ZoneInfo('Asia/Shanghai')))
        self.assertNotIn('已记录时段', result['reply'])
        self.assertIn('不能据此判断当前无号', result['reply'])

    def test_complete_directory_and_slot_counts(self):
        people = school.catalog()['counselors']
        self.assertEqual(len({p['name'] for p in people}), 42)
        self.assertTrue(all(p['intro'] and len(p['daily_counts']) == 8 for p in people))
        self.assertEqual(sum(len(p['slots']) for p in people), 87)
        for person in people:
            for day in person['daily_counts']:
                self.assertEqual(sum(s['date'] == day['date'] for s in person['slots']), day['remaining'])

    def test_simulation_uses_only_exact_unexpired_slots(self):
        slots = school.snapshot_schedule(NOW)
        self.assertEqual(len(slots), 87)
        self.assertEqual(len({s['id'] for s in slots}), 87)
        self.assertTrue(all(s['source_kind'] == 'school_snapshot' and not s['live'] for s in slots))
        self.assertEqual(school.snapshot_schedule(datetime(2027,1,1,tzinfo=ZoneInfo('Asia/Shanghai'))), [])

    def test_dynamic_schedule_provider_rechecks_on_booking(self):
        import tempfile
        from local_service_store import LocalServiceStore
        with tempfile.TemporaryDirectory() as tmp:
            slots = school.snapshot_schedule(NOW)
            store = LocalServiceStore(Path(tmp)/'records.json', lambda: slots)
            chosen = slots[0]['id']
            result = store.apply('book', {'slotId': chosen})
            self.assertEqual(result['booking']['title'], '咨询意向（未提交）')
            result['booking']['title'] = '旧版预约标题'
            store.path.write_text(json.dumps(result), encoding='utf-8')
            self.assertEqual(store.snapshot()['booking']['title'], '咨询意向（未提交）')
            slots[0]['full'] = True
            waiting = store.apply('book', {'slotId': chosen})
            self.assertEqual(waiting['waitlist']['title'], '候补意向（未提交）')
            store.apply('cancel', {'id': result['booking']['id']})
            slots.clear()
            with self.assertRaises(ValueError):
                store.apply('book', {'slotId': chosen})

    def test_invalid_date(self):
        self.assertIn('日期格式有误', school.query('2026-13-40有号吗', now=NOW)['reply'])


if __name__ == '__main__':
    unittest.main()
