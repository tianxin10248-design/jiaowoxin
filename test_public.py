import unittest

from fastapi.testclient import TestClient

from jiaowoxin_workflow import run_booking_workflow
from public_app import app

class PublicReleaseTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_answers(self):
        for question, expected in [
            ("第一次咨询怎么约", "交我办"), ("中心几楼", "四层"),
            ("咨询时可以聊什么", "学业压力"), ("服务对象有哪些", "全日制"),
            ("几点开门", "8:30"), ("明天有号吗", "时段"),
            ("能改期吗", "没有说明"), ("不想活了", "急救"),
        ]:
            with self.subTest(question=question):
                r = self.client.post("/api/guide", json={"question": question})
                self.assertEqual(r.status_code, 200)
                self.assertIn(expected, r.json()["answer"])
        self.assertEqual(self.client.post("/api/guide", json={"question":" "}).status_code, 422)

    def test_group_recruitment_points_to_notices_without_promising_a_place(self):
        for question in ["团辅在哪里报名？", "工作坊还有名额吗？", "心理活动通知在哪看？"]:
            data = self.client.post("/api/guide", json={"question": question}).json()
            self.assertIn("当期通知", data["answer"])
            self.assertNotIn("交我办", data["answer"])
            self.assertIn("已结束", data["sources"][0]["title"])
            self.assertEqual(data["sources"][0]["url"], "https://mp.weixin.qq.com/s/8KNVfuDrtZhoR7Q_5VxSMQ")
        urgent = self.client.post("/api/guide", json={"question": "不想活了，能报名团辅吗？"})
        self.assertEqual(urgent.json()["sources"], [])

    def test_site_specific_booking_and_urgent_priority(self):
        result = self.client.post("/api/guide", json={"question": "徐汇校区怎么预约？"})
        self.assertIn("交我办", result.json()["answer"])
        self.assertIn("没有说明", result.json()["answer"])
        self.assertIn("frame-ancestors 'none'", result.headers["content-security-policy"])
        urgent = self.client.post("/api/guide", json={"question": "不想活了，徐汇校区怎么预约？"})
        self.assertEqual(urgent.json()["sources"], [])
        self.assertNotIn("交我办", urgent.json()["answer"])

    def test_isolated_routes(self):
        for path in ("/api/local/records", "/api/schedule", "/api/local/publish",
                     "/api/local/book", "/api/local/cancel", "/api/config", "/api/chat"):
            for method in ("GET", "POST"):
                self.assertEqual(self.client.request(method, path).status_code, 404)
        self.assertEqual(self.client.get("/demo/").status_code, 404)
        self.assertEqual(self.client.get("/demo/slots").status_code, 404)
        self.assertEqual(self.client.post("/demo/slots").status_code, 404)
        self.assertEqual(self.client.get("/assets/public_app.py").status_code, 404)

    def test_original_workflow_contract(self):
        self.assertEqual(run_booking_workflow(lambda: {"slots": ["test"]}, lambda data: data["slots"]), ["test"])

if __name__ == "__main__":
    unittest.main()
