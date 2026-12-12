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

    def test_unknown_mode_and_campus_are_not_inferred(self):
        result = school.query('线上心理咨询', now=NOW)
        self.assertEqual(result['counselors'], [])
        self.assertIn('不代表', result['reply'])
        result = school.query(filters={'campus':'闵行校区'}, now=NOW)
        self.assertIn('任芳旻', [p['name'] for p in result['counselors']])
        self.assertTrue(all(s['campus']=='闵行校区' for p in result['counselors'] for s in p['slots']))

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
