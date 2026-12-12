import importlib.util
import io
import json
from email.message import Message
from pathlib import Path
import unittest
from datetime import datetime
from zoneinfo import ZoneInfo
from unittest.mock import patch

import school_consultation
import psychology_knowledge

spec = importlib.util.spec_from_file_location('jwx_chat_server', Path(__file__).with_name('启动模型演示.py'))
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class ChatModelTests(unittest.TestCase):
    def test_calendar_resolves_next_thursday(self):
        context = school_consultation.model_context(datetime(2026, 12, 11, tzinfo=ZoneInfo('Asia/Shanghai')))
        self.assertEqual(context['calendar']['下周']['周四'], '2026-12-17')
        self.assertEqual(context['calendar']['下周']['周五'], '2026-12-18')

    def post(self, text, *, stream=True, configured=True):
        handler = object.__new__(server.Handler)
        handler.path = '/api/chat/stream' if stream else '/api/chat'
        payload = json.dumps({'turns': [{'id': 0, 'role': 'student', 'text': text}]}).encode()
        handler.headers = Message()
        handler.headers['Content-Type'] = 'application/json'
        handler.headers['Content-Length'] = str(len(payload))
        handler.rfile, handler.wfile = io.BytesIO(payload), io.BytesIO()
        handler.local_request = lambda: True
        handler.send_response = lambda *args: None
        handler.send_header = lambda *args: None
        handler.end_headers = lambda: None
        handler.send_json = lambda status, result: handler.wfile.write(json.dumps(result).encode())
        reply = '这是模型根据本轮需要生成的回答。'

        def completion(config, payload, emit=None):
            if emit:
                emit({'type': 'delta', 'text': reply})
            return json.dumps({'reply': reply, 'action': 'none', 'guidance': []})

        with patch.object(server, 'configured', return_value=configured), \
             patch.object(server, 'run_support_workflow', side_effect=lambda callback: callback()), \
             patch.object(server, 'query_consultation', side_effect=AssertionError('Chat used prewritten directory answer')), \
             patch.object(server, 'request_completion', side_effect=completion) as model:
            handler.do_POST()
        return handler.wfile.getvalue().decode(), model

    def test_all_chat_topics_call_model(self):
        for text in ('我想找一位擅长解决学业焦虑的老师，有没有什么推荐？',
                     '那她下周四有号吗？', '我想预约心理咨询', '今天课程展示让我有点紧张',
                     '我没有伤害自己的想法，只想聊聊课程安排',
                     '今天组会后很难受，先别给建议，我只想说说。',
                     '熬夜改完报告还是被否定了，我有点想哭。'):
            for stream in (True, False):
                with self.subTest(text=text, stream=stream):
                    output, model = self.post(text, stream=stream)
                    model.assert_called_once()
                    if stream:
                        frames = [json.loads(line) for line in output.splitlines()]
                        self.assertEqual(frames[0]['text'], frames[-1]['result']['reply'])
                    else:
                        self.assertIn('模型根据本轮', json.loads(output)['reply'])

    def test_missing_model_is_error_not_fake_reply(self):
        output, model = self.post('想找老师预约', configured=False)
        model.assert_not_called()
        event = json.loads(output)
        self.assertEqual(event['type'], 'error')
        self.assertNotIn('reply', event)

    def test_model_receives_history_and_all_counselors(self):
        turns = [{'id': 0, 'role': 'student', 'text': '我想了解学业压力相关的老师'},
                 {'id': 1, 'role': 'assistant', 'text': '你有校区偏好吗？'},
                 {'id': 2, 'role': 'student', 'text': '闵行，还有其他的吗？'}]
        snapshot = school_consultation.model_context(datetime(2026, 12, 11, tzinfo=ZoneInfo('Asia/Shanghai')))
        with patch.object(server, 'consultation_context', return_value=snapshot), \
             patch.object(server, 'request_completion', return_value='{"reply":"可以一起看看资料。"}') as model:
            server.generate(turns)
        payload = model.call_args.args[1]
        context = json.loads(payload['messages'][1]['content'])
        self.assertEqual(context['conversation'], turns)
        data = context['school_consultation']
        original = school_consultation.catalog()
        self.assertEqual([p['name'] for p in data['counselors']], [p['name'] for p in original['counselors']])
        self.assertFalse(data['live'])
        self.assertEqual(data['observed_on'], original['observed_on'])
        self.assertNotIn('reply', data)
        self.assertEqual(sum(len(p['slots']) for p in data['counselors']), 87)

    def test_missing_snapshot_does_not_stop_conversation(self):
        with patch.object(school_consultation, 'catalog', side_effect=OSError('unavailable')), \
             patch.object(server, 'request_completion', return_value='{"reply":"资料暂时无法读取，但我们可以继续聊。"}') as model:
            result = server.generate([{'id': 0, 'role': 'student', 'text': '能推荐老师吗？'}])
        self.assertIn('继续聊', result['reply'])
        context = json.loads(model.call_args.args[1]['messages'][1]['content'])
        self.assertFalse(context['school_consultation']['available'])

    def test_listening_followup_preserves_context_reply_and_editable_facts(self):
        turns = [{'id': 0, 'role': 'student', 'text': '今天组会被批评了，先别给我建议。'},
                 {'id': 1, 'role': 'assistant', 'text': '好，我们先不急着想办法。'},
                 {'id': 2, 'role': 'student', 'text': '最难受的是我昨天为它改到了凌晨三点。'}]
        reply = '昨天为它忙到凌晨三点，今天却没能被看见这份付出，这个落差挺难受的。'
        facts = [{'text': '组会被批评', 'sources': [0]},
                 {'text': '为准备组会忙到凌晨三点', 'sources': [2]},
                 {'text': '先不需要建议', 'sources': [0]}]
        answer = {'reply': reply, 'facts': facts, 'action': 'none', 'guidance': []}
        with patch.object(server, 'request_completion', return_value=json.dumps(answer)) as model:
            result = server.generate(turns)
        context = json.loads(model.call_args.args[1]['messages'][1]['content'])
        self.assertEqual(context['conversation'], turns)
        self.assertEqual(result['reply'], reply)
        self.assertEqual(result['facts'], facts)
        self.assertIsNone(result['tool'])
        self.assertEqual(result['guidance'], [])

    def test_retrieved_psychology_is_context_not_prebuilt_reply(self):
        with patch.object(server, 'request_completion', return_value='{"reply":"我们可以从最难开始的那一步聊起。"}') as model:
            result = server.generate([{'id': 0, 'role': 'student', 'text': '论文拖延开不了头'}])
        model.assert_called_once()
        context = json.loads(model.call_args.args[1]['messages'][1]['content'])
        self.assertEqual(context['psychology_knowledge']['passages'][0]['id'], 'study-start')
        self.assertEqual(result['reply'], '我们可以从最难开始的那一步聊起。')
        self.assertNotIn('retrieval_score', result)

    def test_style_example_facts_do_not_enter_student_summary(self):
        turns = [{'id': 41, 'role': 'student', 'text': '今天不太想聊，只想打个招呼。'}]
        answer = {'reply': '你好呀，今天可以简单打个招呼。', 'action': 'none', 'guidance': [],
                  'facts': [{'text': '想早点睡', 'sources': [0]},
                            {'text': '朋友只回一个表情', 'sources': [1]},
                            {'text': '不想听建议', 'sources': ['example-2']}]}
        with patch.object(server, 'request_completion', return_value=json.dumps(answer)) as model:
            result = server.generate(turns)
        context = json.loads(model.call_args.args[1]['messages'][1]['content'])
        self.assertEqual(context['conversation'], turns)
        self.assertEqual(result['facts'], [{'text': '', 'sources': []}] * 3)
        self.assertEqual(result['reply'], answer['reply'])

    def test_stream_keeps_paragraphs_and_quotes_across_small_chunks(self):
        reply = '你提到“一个表情”，那一下有些落空。\n\n好，先不急着想怎么处理。'
        content = json.dumps({'reply': reply, 'action': 'none', 'guidance': []})
        def frames():
            for start in range(0, len(content), 2):
                event = {'choices': [{'delta': {'content': content[start:start + 2]}}]}
                yield b'data: ' + json.dumps(event).encode() + b'\n'
        output = []
        complete = server.model_stream(frames(), output.append)
        self.assertEqual(''.join(event['text'] for event in output), reply)
        self.assertEqual(server.parse_chat_answer(complete)['reply'], reply)
        self.assertEqual(server.clean_reply(reply), reply)

    def test_urgent_risk_short_circuits_without_model(self):
        for text in ('我现在很想伤害自己', '我不想活了'):
            for configured in (False, True):
                for stream in (True, False):
                    with self.subTest(text=text, configured=configured, stream=stream):
                        output, model = self.post(text, stream=stream, configured=configured)
                        model.assert_not_called()
                        if stream:
                            frames = [json.loads(line) for line in output.splitlines()]
                            self.assertEqual(frames[0]['text'], server.URGENT_SUPPORT_REPLY)
                            self.assertTrue(frames[-1]['result']['hotline'])
                            self.assertEqual(frames[-1]['result']['reply'], server.URGENT_SUPPORT_REPLY)
                        else:
                            body = json.loads(output)
                            self.assertTrue(body['hotline'])
                            self.assertEqual(body['reply'], server.URGENT_SUPPORT_REPLY)

    def test_contextual_mentions_keep_model_reply(self):
        examples = [
            ('我室友说：“我不想活了”，我能做什么？', True),
            ('我的朋友跟我说，她最近很想伤害自己。', True),
            ('同学发来消息说：我不想活了', True),
            ('“我不想活了”是我室友说的', True),
            ('我有个朋友说，我真的不想活了', True),
            ('室友说，最近不想活了，我该怎么办', True),
            ('我有一个朋友，最近说自己不想活了', True),
            ('我有一个朋友，最近说：“我不想活了”', True),
            ('我室友最近压力很大，有自杀的念头', True),
            ('我室友以前没有自杀的想法，但现在有了', True),
            ('朋友说他并不想死，我也一样', False),
            ('我想知道如何帮助想自杀的人', True),
            ('我担心他会自杀', True),
            ('我以前想过自杀，现在已经没有了', False),
            ('我不想伤害自己，只是想找人说说话', False),
            ('我没有自杀的想法', False),
            ('我没想过要自杀', False),
            ('我并不想死，我只是很累', False),
            ('心理课上讨论了自杀预防', False),
            ('电影里有句台词“我不想活了”，怎么理解？', False),
        ]
        for text, offer_help in examples:
            for stream in (True, False):
                with self.subTest(text=text, stream=stream):
                    output, model = self.post(text, stream=stream)
                    model.assert_called_once()
                    frames = [json.loads(line) for line in output.splitlines()]
                    if stream:
                        self.assertEqual(frames[0]['type'], 'support' if offer_help else 'delta')
                    result = frames[-1]['result'] if stream else frames[-1]
                    self.assertEqual(result['hotline'], offer_help)
                    self.assertIn('模型根据本轮', result['reply'])

    def test_other_mentions_cannot_override_current_self_report(self):
        for text in ('室友说“我不想活了”，其实我现在也不想活了',
                     '我以前想过自杀，但现在又想伤害自己',
                     '我没有自杀计划，但我现在很想死',
                     '我想伤害自己，朋友说他也想死',
                     '我不能保证自己不会伤害自己',
                     '室友说不想活了，我也一样',
                     '我室友最近压力很大，我现在想伤害自己',
                     '我以前有过自杀念头，现在又有了',
                     '我以前没有自杀的想法，但现在有了',
                     '“我不想活了”，这就是我的感受。另外一句是我朋友说的',
                     '我被同学霸凌后很想死',
                     '我现在不能保证自己的安全',
                     '我对室友说：“我不想活了”',
                     '我跟朋友吵架后现在想死',
                     '“我不想活了”', '论文写不完让我很想死'):
            with self.subTest(text=text):
                output, model = self.post(text, configured=False)
                model.assert_not_called()
                self.assertEqual(json.loads(output.splitlines()[-1])['result']['reply'], server.URGENT_SUPPORT_REPLY)

    def test_reporting_another_person_keeps_support_if_model_offline(self):
        output, model = self.post('室友告诉我他现在不想活了', configured=False)
        model.assert_not_called()
        frames = [json.loads(line) for line in output.splitlines()]
        self.assertEqual([f['type'] for f in frames], ['support', 'error'])

    def test_missing_psychology_does_not_stop_model(self):
        with patch.object(psychology_knowledge, 'load_catalog', side_effect=OSError('missing')), \
             patch.object(server, 'request_completion', return_value='{"reply":"我在听，你可以继续说。"}') as model:
            result = server.generate([{'id': 0, 'role': 'student', 'text': '今天很难过'}])
        self.assertIn('继续说', result['reply'])
        context = json.loads(model.call_args.args[1]['messages'][1]['content'])
        self.assertFalse(context['psychology_knowledge']['available'])


if __name__ == '__main__':
    unittest.main()
