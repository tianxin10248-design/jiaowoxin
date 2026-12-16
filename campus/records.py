"""Strict projection of records explicitly saved in the campus student UI.

Authentication, ownership, versioning and transport size limits belong to the
storage service. These objects carry neither user identifiers nor session data.
"""
from datetime import date
import json
import re

PROFILE_KEY = "jiaowoxin_student_profile_v1"
CHAT_PREFIX = "jiaowoxin_chat_v1:"
_ID = re.compile("[a-f0-9]{32}")
_CLOCK = r"(?:[01][0-9]|2[0-3]):[0-5][0-9]"
# Match String.trim() in the check-in form, including a Unicode BOM.
_JS_SPACE = "\t\n\v\f\r \xa0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff" + "".join(map(chr, range(0x2000, 0x200b)))
_ROOMS = {"letian", "qiyun", "zuowang", "xingchen", "diechuan", "zizai", "digital"}
_FEELINGS = set("紧绷 透支 迷茫 委屈 自责 孤独 麻木 安心 稍松一口气 期待 愉快 充实".split())
_MOOD_WORDS = [set(line.split()) for line in (
    "绝望 痛苦 无助 恐惧 透支 崩溃 孤独 自责 委屈 麻木",
    "焦虑 紧绷 透支 委屈 自责 孤独 挫败 迷茫 烦躁 难过",
    "担心 疲惫 纠结 失落 不安 无聊 迷茫 紧张 烦躁 遗憾",
    "平静 淡然 放空 专注 犹豫 若有所思 好奇 无感",
    "轻松 满足 好奇 期待 舒适 安心 松弛 欣慰 被理解 有动力",
    "安心 开心 充实 感激 自信 有成就感 被支持 松弛 充满希望 喜悦",
    "幸福 欢欣 兴奋 感动 自豪 开心 感激 充满希望 有成就感 被支持"
)]
_TOPICS = set("考试测验 论文实验 答辩展示 赶DDL 拖延卡住 熬夜睡不好 精力不错 运动放松 独处充电 导学沟通 宿舍同伴 亲密关系 升学求职 家庭".split())
_SUMMARY = {
    "concern": "主要困扰", "impact": "日常影响", "goal": "希望获得的帮助",
    "thoughts": "卡住我的想法", "strengths": "我已经做过的努力 / 支撑我的力量",
    "nextStep": "我打算先试的一小步",
}
# Counts, lowest and highest scores per item, as in scoreQuestionnaire.
_SCALES = {
    "phq9": ([9], 0, 3),
    "gad7": ([7], 0, 3),
    "ipip50": ([10] * 5, 1, 5),
    "onet60": ([10] * 6, 0, 1),
    "orvis": ([12, 13, 13, 14, 10, 10, 10, 10], 1, 5),
}
_BASE = {"uid", "savedAt"}
_DIARY = _BASE | {"emotions", "tags"}


def _check(condition):
    if not condition:
        raise ValueError("记录格式无效")


def _object(pairs):
    # Never let a repeated field hide data in the retained raw JSON string.
    result = dict(pairs)
    _check(len(result) == len(pairs))
    return result


def _fields(value, required, optional=()):
    _check(type(value) is dict and required <= value.keys() <= required.union(optional))


def _integer(value, low, high):
    _check(type(value) is int and low <= value <= high)


def _timestamp(value):
    _integer(value, 1, 253402300799999)


def _string(value, limit, *, required=False, js=True):
    _check(isinstance(value, str) and "\x00" not in value)
    _check(not required or value.strip())
    # HTML maxlength uses UTF-16 code units. Model limits use code points.
    units = len(value.encode("utf-16-le")) // 2
    _check((units if js else len(value)) <= limit)


def _choices(values, options, limit):
    _check(type(values) is list and len(values) <= limit)
    _check(all(isinstance(v, str) and v in options for v in values))
    _check(len(set(values)) == len(values))


def _chat(entry):
    _fields(entry, {"title", "updated", "messages", "hotline"}, {"archived"})
    _check(type(entry.get("archived", False)) is bool)
    _string(entry["title"], 40, required=True)
    _timestamp(entry["updated"])
    _check(type(entry["hotline"]) is bool)
    messages = entry["messages"]
    _check(type(messages) is list and messages and len(messages) % 2 == 0)
    for index, msg in enumerate(messages):
        _fields(msg, {"who", "text"}, {"schoolConsult","sentAt"})
        if "sentAt" in msg:
            _timestamp(msg["sentAt"])
        _check(msg["who"] == ("助手" if index % 2 else "学生"))
        _check(type(msg.get("schoolConsult", False)) is bool)
        _string(msg["text"], 1200 if index % 2 else 600, required=True, js=index % 2 == 0)


def _score(item):
    # Never store an individual answer, conditional difficulty question or
    # a flag that reveals the response to one specific question.
    _fields(item, _BASE | {"id", "totals", "counts"})
    _check(isinstance(item["id"], str) and item["id"] in _SCALES)
    counts, low, high = _SCALES[item["id"]]
    _check(item["counts"] == counts and all(type(n) is int for n in item["counts"]))
    _check(type(item["totals"]) is list and len(item["totals"]) == len(counts))
    for total, count in zip(item["totals"], counts):
        _integer(total, count * low, count * high)


def _checkin(item):
    # changeProfile stores fresh entries before decodeProfile adds time/updatedAt.
    _fields(item, _DIARY | {"date", "mood", "note"}, {"updatedAt", "time", "happyMoment", "mode", "level", "custom"})
    if "level" in item or "mode" in item or "custom" in item:
        _integer(item["level"], 1, 7)
        _check(item["mode"] in ("now", "day"))
        _string(item.get("custom", ""), 32)
    _integer(item["mood"], 1, 5)
    _string(item["note"], 500)
    if "happyMoment" in item:
        moment = item["happyMoment"]
        _string(moment, 120)
        _check(moment == moment.strip(_JS_SPACE))
    _check(date.fromisoformat(item["date"]).isoformat() == item["date"])
    if "time" in item:
        _check(re.fullmatch(_CLOCK, item["time"]))


def _summary(item):
    if item.get("daily") is True:
        _fields(item, _DIARY | _SUMMARY.keys() | {
            "daily","suds","nextStepHelpful","chatId","sources","editedByUser","text"
        }, {"updatedAt"})
        _check(all(item[k]=="" for k in _SUMMARY) and item["suds"] is None and
               item["nextStepHelpful"] is False and item["editedByUser"] is True and
               item["chatId"] is None and item["sources"]==[[],[],[]] and not item["tags"] and not item["emotions"])
        _string(item["text"], 1800, required=True)
        return
    _fields(item, _DIARY | _SUMMARY.keys() | {
        "suds", "nextStepHelpful", "chatId", "sources", "editedByUser", "text"
    }, {"updatedAt"})
    # Deleting a chat need not delete an independently saved summary.
    _check(item["chatId"] is None or _ID.fullmatch(item["chatId"]))
    _check(type(item["editedByUser"]) is bool and type(item["nextStepHelpful"]) is bool)
    _check(not item["nextStepHelpful"] or item["nextStep"])
    _check(type(item["sources"]) is list and len(item["sources"]) == 3)
    for refs in item["sources"]:
        _check(type(refs) is list and len(refs) <= 16)
        for ref in refs:
            _integer(ref, 1, 2**53 - 1)
        _check(len(refs) == len(set(refs)))

    # Match profileSummaryText, so a redundant display field cannot carry
    # unrelated text that the student would never see upon reopening.
    lines = []
    if item["emotions"]:
        lines.append("情绪：" + "、".join(item["emotions"]))
    if item["suds"] is not None:
        _integer(item["suds"], 0, 10)
        lines.append(f"主观困扰度：{item['suds']} / 10")
    if item["tags"]:
        lines.append("情境：" + "、".join(item["tags"]))
    for key, label in _SUMMARY.items():
        _string(item[key], 1200)
        if item[key]:
            suffix = "（试过，有点用）" if key == "nextStep" and item["nextStepHelpful"] else ""
            lines.append(label + "：" + item[key] + suffix)
    _check(lines and item["text"] == "\n".join(lines))


def _profile(profile):
    checks = {"checkins": _checkin, "archive": _summary, "assessmentHistory": _score}
    _fields(profile, {"schemaVersion"}, {*checks, "joined", "roomBooking"})
    _integer(profile["schemaVersion"], 2, 2)
    if "joined" in profile:
        _check(type(profile["joined"]) is bool)
    if "roomBooking" in profile:
        room = profile["roomBooking"]
        _fields(room, {"roomId", "time"})
        _check(room["roomId"] in _ROOMS)
        _check(re.fullmatch(r"周[一二三四五六日] " + _CLOCK, room["time"]))

    seen = set()
    for key, check_item in checks.items():
        rows = profile.get(key, [])
        _check(type(rows) is list and len(rows) + len(seen) <= 10000)
        for item in rows:
            _check(type(item) is dict and _ID.fullmatch(item["uid"]) and item["uid"] not in seen)
            seen.add(item["uid"])
            _timestamp(item["savedAt"])
            check_item(item)
            if key != "assessmentHistory":
                _timestamp(item.get("updatedAt", item["savedAt"]))
                if key == "checkins" and "level" in item:
                    _choices(item["emotions"], _MOOD_WORDS[item["level"] - 1], 2)
                else:
                    _choices(item["emotions"], _FEELINGS, 2 if key == "checkins" else 3)
                _choices(item["tags"], _TOPICS, len(_TOPICS))


def validate(data: dict) -> None:
    """Validate one replacement snapshot or raise ValueError without echoing its contents."""
    try:
        _check(type(data) is dict)
        for key, raw in data.items():
            _check(isinstance(key, str) and isinstance(raw, str))
            if key == PROFILE_KEY:
                validator = _profile
            else:
                _check(key.startswith(CHAT_PREFIX) and _ID.fullmatch(key[len(CHAT_PREFIX):]))
                validator = _chat
            validator(json.loads(raw, object_pairs_hook=_object))
    except (KeyError, TypeError, ValueError, OverflowError, RecursionError):
        raise ValueError("记录格式无效，请重新打开页面确认。") from None
