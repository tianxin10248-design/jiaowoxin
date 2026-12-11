import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import psychology_knowledge as kb


def turns(*texts):
    return [{"id": i, "role": "student", "text": text} for i, text in enumerate(texts)]


class PsychologyKnowledgeTests(unittest.TestCase):
    def test_sources_boundaries_and_small_corpus(self):
        data = kb.load_catalog()
        self.assertEqual(len(data['entries']), 15)
        self.assertEqual(len(data['sources']), 10)
        self.assertEqual(len({e['topic'] for e in data['entries']}), 5)
        self.assertTrue(all(s['url'].startswith('https://') and s['section'] for s in data['sources']))
        self.assertTrue(all(e['application_boundary'] and len(e['content']) < 180 for e in data['entries']))
        self.assertIn('未经', data['review_status'])

    def test_campus_queries_retrieve_relevant_passage(self):
        # Synthetic regression fixtures, not a clinical or held-out efficacy evaluation.
        cases = [
            ('期末快到了，越复习越紧张', 'study-stress'),
            ('论文一直拖到最后一晚，我开不了头', 'study-start'),
            ('事情太多了，不知道先做哪个', 'study-plan'),
            ('舍友半夜打游戏吵得我睡不着', 'relationship-talk'),
            ('朋友总找我倾诉，我已经很累但不敢说不', 'relationship-boundaries'),
            ('刚上大学，很想家，觉得不适应', 'adapt-transition'),
            ('周末总是一个人，没朋友一起吃饭', 'adapt-connection'),
            ('看朋友圈觉得所有同学都比我优秀', 'adapt-comparison'),
            ('一次考试考砸了，我觉得自己就是个废物', 'emotion-thought'),
            ('我觉得难过是不对的，必须忍住不能哭', 'emotion-space'),
            ('这几天失眠，还一直喝咖啡提神', 'emotion-rest'),
            ('难受两周了，已经影响学习，我要不要找老师', 'help-professional'),
            ('在交我办怎么预约心理咨询', 'help-booking'),
            ('咨询会告诉家长或者辅导员吗', 'help-privacy'),
            ('我现在不想活了，不能保证自己的安全', 'help-urgent'),
        ]
        for query, expected in cases:
            with self.subTest(query=query):
                result = kb.retrieve(turns(query))
                self.assertEqual(result['passages'][0]['id'], expected)

    def test_no_irrelevant_filler(self):
        for query in ('你好', '谢谢你', 'Python怎么读取CSV', '今天天气怎么样', '今天食堂吃什么'):
            with self.subTest(query=query):
                self.assertEqual(kb.retrieve(turns(query))['passages'], [])

    def test_followup_and_explicit_topic_switch(self):
        result = kb.retrieve(turns('我写论文一直拖延', '那怎么开始呢？'))
        self.assertIn('study-start', [p['id'] for p in result['passages']])
        switched = kb.retrieve(turns('我写论文一直拖延', '现在想问心理咨询怎么预约'))
        self.assertEqual(switched['passages'][0]['id'], 'help-booking')
        self.assertNotIn('study-start', [p['id'] for p in switched['passages']])
        no_assistant_evidence = turns('你好') + [{'role': 'assistant', 'text': '你需要预约心理咨询吗？'}]
        self.assertEqual(kb.retrieve(no_assistant_evidence)['passages'], [])

    def test_budget_includes_metadata_and_boundaries(self):
        result = kb.model_context(turns('考试焦虑睡不着，室友吵架，我想预约咨询'))
        self.assertLessEqual(len(result['passages']), 3)
        self.assertLessEqual(len(json.dumps(result, ensure_ascii=False)), kb.MAX_CONTEXT_CHARS)
        self.assertTrue(all(p['application_boundary'] and p['sources'] for p in result['passages']))

    def test_missing_or_invalid_catalog_is_not_fake_evidence(self):
        for error in (OSError('missing'), ValueError('invalid')):
            with patch.object(kb, 'load_catalog', side_effect=error):
                result = kb.model_context(turns('考试紧张'))
                self.assertFalse(result['available'])
                self.assertEqual(result['passages'], [])
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / 'bad.json'
            file.write_text(json.dumps({'sources': [], 'entries': [{
                'id': 'bad', 'content': 'text', 'application_boundary': 'limit', 'source_ids': ['unknown']
            }]}))
            with self.assertRaises(ValueError):
                kb.load_catalog(file)


if __name__ == '__main__':
    unittest.main()
