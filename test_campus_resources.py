import json
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import urlsplit

import campus_resources as resources
import 启动模型演示 as model


class CampusResourceTests(TestCase):
    def generate(self, text, selected=None, *, action="none", local_lookup=False):
        def respond(config, payload, emit):
            self.sent = json.loads(payload["messages"][1]["content"])
            return json.dumps({"reply": "可以从这里开始。", "resources": selected, "action": action})

        with patch.object(model, "psychology_context", return_value={}):
            return model.generate([{"id": 1, "role": "student", "text": text}],
                                  directory={"local_lookup": local_lookup}, completion=respond)

    def test_public_directory(self):
        self.assertEqual(len(resources.CATALOG), 6)
        self.assertEqual(set(resources.BY_ID), set(resources.PATTERNS))
        for item in resources.CATALOG:
            self.assertTrue(item["contact"] and item["opening"] and item["first"])
            self.assertGreaterEqual(len(item["steps"]), 2)
            for link in [item["url"], item["source"]] + ([item["extra"]["url"]] if "extra" in item else []):
                url = urlsplit(link)
                self.assertEqual(url.scheme, "https")
                self.assertTrue(url.hostname.endswith(".sjtu.edu.cn"))
                self.assertIsNone(url.username)
            if "email" in item:
                self.assertTrue(item["email"].endswith("@sjtu.edu.cn"))
            if "phone" in item:
                self.assertRegex(item["phone"], r"^021-\d{8}$")

    def test_all_examples_without_structured_model_selection(self):
        for text, category in [("家庭经济压力很大", "aid"), ("我和室友关系不好", "housing"),
                               ("对未来就业很迷茫", "career"), ("校园网连不上", "network"),
                               ("想找人聊聊", "counseling"), ("遇到权益受损的问题", "rights")]:
            with self.subTest(text=text):
                result = self.generate(text)
                self.assertEqual(result["resources"], [category])
                self.assertIn(category, self.sent["campus_services"]["matches"])
                self.assertNotIn("sjtu.edu.cn", str(self.sent["campus_services"]))

    def test_semantic_selection_and_id_filter(self):
        self.assertEqual(self.generate("在秋招和继续读书之间摇摆", ["career", "career"])["resources"], ["career"])
        self.assertNotIn("resources", self.generate("你好", [{"id":"bad"}, "https://example.org"]))
        self.assertEqual(self.generate("室友每天打游戏，学费也交不起，担心挂科", ["career"])["resources"],
                         ["housing", "aid"])

    def test_protect_refusal_crisis_and_existing_directory(self):
        self.assertNotIn("resources", self.generate("没有经济压力，但我担心挂科", ["aid"]))
        self.assertNotIn("resources", self.generate("学业困难、担心挂科", ["study"]))
        for text in ["我只想吐槽，室友太吵了", "我没有经济压力", "我和室友没有矛盾", "担心挂科，我不想活了", "室友说想死"]:
            with self.subTest(text=text):
                self.assertNotIn("resources", self.generate(text, ["housing"]))
        self.assertNotIn("resources", self.generate("我担心挂科，推荐个咨询师", ["study"], local_lookup=True))
        result = self.generate("想预约心理咨询", ["counseling"], action="slots")
        self.assertEqual(result["tool"]["kind"], "slots")
        self.assertNotIn("resources", result)
