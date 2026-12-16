"""Synthetic student records only. The tests do not write to the application store."""
import json
import unittest

from campus.records import CHAT_PREFIX, PROFILE_KEY, validate

UID = "0123456789abcdef" * 2
NOW = 1797062400000
CHAT_KEY = CHAT_PREFIX + UID


def profile(**extra):
    return {PROFILE_KEY: json.dumps({"schemaVersion": 2, **extra}, ensure_ascii=False)}


def chat(**extra):
    payload = {
        "title": "第一次聊天", "updated": NOW, "hotline": False,
        "messages": [{"who": "学生", "text": "考试前怎么调整作息？", "schoolConsult": False},
                     {"who": "助手", "text": "你一般几点休息？", "schoolConsult": False}],
    }
    return {CHAT_KEY: json.dumps({**payload, **extra}, ensure_ascii=False)}


def checkin(**extra):
    return {"uid": "a" * 32, "savedAt": NOW, "date": "2026-12-12", "note": "",
            "mood": 4, "emotions": ["安心", "稍松一口气"], "tags": ["赶DDL"], **extra}


def summary(**extra):
    return {
        "uid": "b" * 32, "savedAt": NOW, "chatId": UID, "sources": [[1], [], []],
        "suds": 0, "editedByUser": True, "emotions": ["紧绷"], "tags": ["考试测验"],
        "concern": "期末", "impact": "", "goal": "", "thoughts": "", "strengths": "",
        "nextStep": "按时休息", "nextStepHelpful": False,
        "text": "情绪：紧绷\n主观困扰度：0 / 10\n情境：考试测验\n主要困扰：期末\n我打算先试的一小步：按时休息",
        **extra,
    }


def score(**extra):
    return {"uid": "c" * 32, "savedAt": NOW, "id": "phq9", "totals": [0], "counts": [9], **extra}


class CampusRecordsTests(unittest.TestCase):
    def reject(self, *cases):
        for index, obj in enumerate(cases):
            with self.subTest(case=index):
                with self.assertRaises(ValueError) as error:
                    validate(obj)
                self.assertNotIn("不可回显", str(error.exception))

    def test_daily_and_timestamped_messages(self):
        entry = summary(daily=True, text="今天我去图书馆了。", concern="", nextStep="", suds=None,
                        chatId=None, tags=[], emotions=[], sources=[[], [], []])
        validate(profile(archive=[entry]))
        turns = [{"who": "学生", "text": "我去图书馆了", "sentAt": NOW}, {"who": "助手", "text": "你好"}]
        validate(chat(messages=turns))
        self.reject(profile(archive=[dict(entry, text="")]), profile(archive=[dict(entry, concern="额外内容")]),
                    chat(messages=[dict(turns[0], sentAt="未知"), turns[1]]))

    def test_new_and_normalized_snapshots(self):
        initial = profile(checkins=[checkin()], archive=[summary()], assessmentHistory=[score()])
        self.assertIsNone(validate({**initial, **chat()}))
        new = summary(nextStepHelpful=True, updatedAt=NOW + 1, text=summary()["text"] + "（试过，有点用）")
        edited = profile(checkins=[checkin(note="☀️" * 250, updatedAt=NOW, time="23:59")],
                         archive=[new], assessmentHistory=[])
        validate({**edited, **chat(title="改名" * 20, hotline=True)})
        validate(edited)  # A saved summary survives removal of the chat.
        validate(profile(archive=[summary(chatId=None, sources=[[], [], []])]))
        validate(profile(checkins=[], archive=[], assessmentHistory=[]))
        validate(profile(joined=True, roomBooking={"roomId": "digital", "time": "周日 08:05"}))
        validate({})

    def test_happy_moment_is_optional_and_private_to_its_checkin(self):
        # Old, empty, and new check-ins can coexist in the same snapshot.
        validate(profile(checkins=[checkin(), checkin(uid="1" * 32, happyMoment=""),
                                   checkin(uid="2" * 32, happyMoment="思源湖边\n有晚霞")]))
        for moment in ("晴" * 120, "🌱" * 60):
            validate(profile(checkins=[checkin(happyMoment=moment)]))
        self.reject(*(profile(checkins=[checkin(happyMoment=value)]) for value in (
            None, True, 5, ["不可回显"], {}, "晴" * 121, "🌱" * 61,
            "不可回显\x00", " 未去空白", "尾部空白\u3000", "\ufeff", "\n",
        )))
        self.reject(profile(happyMoment="不可回显"), chat(happyMoment="不可回显"),
                    profile(archive=[summary(happyMoment="不可回显")]),
                    profile(assessmentHistory=[score(happyMoment="不可回显")]))

    def test_only_dimension_totals(self):
        for name, counts, maximum in [
            ("phq9", [9], 3), ("gad7", [7], 3), ("ipip50", [10] * 5, 5),
            ("onet60", [10] * 6, 1), ("orvis", [12, 13, 13, 14, 10, 10, 10, 10], 5),
        ]:
            validate(profile(assessmentHistory=[score(id=name, counts=counts,
                                                     totals=[n * maximum for n in counts])]))
        self.reject(*(profile(assessmentHistory=[score(**patch)]) for patch in [
            {"difficulty": None}, {"needsSupport": False}, {"answers": []},
            {"totals": [True]}, {"counts": [9.0]}, {"totals": [0, 1]}, {"counts": [10]},
            {"id": "mystery"}, {"totals": [28]}, {"totals": [-1]},
            {"id": "ipip50", "counts": [10] * 5, "totals": [9] * 5},
        ]))

    def test_only_persistent_student_objects(self):
        self.reject(None, [], {CHAT_KEY: {}}, {CHAT_KEY: "null"}, {"access_token": "不可回显"},
                    {CHAT_PREFIX + "x" * 32: chat()[CHAT_KEY]}, {"__proto__": "{}"},
                    {PROFILE_KEY: '{"schemaVersion":2,"archive":"不可回显","archive":[]}'},
                    {PROFILE_KEY: "[" * 3000 + "]" * 3000}, {PROFILE_KEY: "不可回显"},
                    profile(schemaVersion=1), profile(schemaVersion=2.0), profile(userId=UID),
                    profile(handoff={"name": "不可回显"}), profile(joined=1),
                    profile(roomBooking={"roomId": "other", "time": "周五 10:00"}),
                    profile(roomBooking={"roomId": "letian", "time": "周六 24:00"}),
                    profile(roomBooking={"roomId": "letian", "time": "周六 20:00", "memo": "不可回显"}))

    def test_chat_is_complete_student_assistant_pairs(self):
        messages = json.loads(chat()[CHAT_KEY])["messages"]
        self.reject(chat(messages=[]), chat(messages=messages[:1]), chat(messages=list(reversed(messages))),
                    chat(messages=[{**messages[0], "who": "system"}, messages[1]]),
                    chat(messages=[{**messages[0], "text": "😀" * 301}, messages[1]]),
                    chat(messages=[messages[0], {**messages[1], "text": "好" * 1201}]),
                    chat(messages=[messages[0], {**messages[1], "tool": {}}]),
                    chat(messages=[messages[0], {**messages[1], "schoolConsult": 0}]),
                    chat(title=" "), chat(title="😀" * 21), chat(title="\x00"), chat(hotline=0),
                    chat(updated=True), chat(updated=float("inf")), chat(draft="不可回显"))

    def test_profile_record_validation(self):
        self.reject(profile(checkins=[checkin()], archive=[summary(uid=checkin()["uid"])]),
                    profile(checkins=[checkin(), checkin()]), profile(checkins=[{}]),
                    profile(checkins=[checkin(uid="legacy-checkin-0")]),
                    profile(checkins=[checkin(savedAt=None)]), profile(checkins=[checkin(mood=True)]),
                    profile(checkins=[checkin(tags=["考试测验", "考试测验"])]),
                    profile(checkins=[checkin(emotions=["安心", "期待", "愉快"])]),
                    profile(checkins=[checkin(date="2026-02-29")]), profile(checkins=[checkin(time="11:60")]),
                    profile(checkins=[checkin(note="好" * 501)]), profile(checkins=[checkin(note={})]),
                    profile(archive=[summary(sources=[[False], [], []])]), profile(archive=[summary(suds=11)]),
                    profile(archive=[summary(text="不可回显")]), profile(archive=[summary(chatId="x")]),
                    profile(archive=[summary(editedByUser=0)]), profile(archive=[summary(memo="不可回显")]))


if __name__ == "__main__":
    unittest.main()
