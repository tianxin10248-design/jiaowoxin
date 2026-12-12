"""Read-only school directory. Snapshots are never advertised as live availability.

Only display data observed in the normal school UI is included. No session cookies,
private contact fields, questionnaires, or booking writes are used.
"""
import json
import re
import hashlib
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

DATA_PATH = Path(__file__).with_name("school_consultation_snapshot.json")
WEEKDAYS = "一二三四五六日"


def catalog():
    # Read each time so a reviewed replacement snapshot does not require restart.
    return json.loads(DATA_PATH.read_text(encoding="utf-8"))


def current_catalog(now):
    """Keep profiles, but remove expired snapshot details from both consumers."""
    data = catalog()
    today = now.date().isoformat()
    people = []
    for person in data["counselors"]:
        counts = [d for d in person["daily_counts"] if d["date"] >= today]
        slots = [s for s in person["slots"]
                 if datetime.fromisoformat(f"{s['date']}T{s['start']}").replace(tzinfo=now.tzinfo) > now]
        people.append({**person, "daily_counts": counts, "slots": slots})
    return {**data, "counselors": people,
            "schedule_expired": not any(p["daily_counts"] or p["slots"] for p in people)}


def shanghai_time(now):
    zone = ZoneInfo("Asia/Shanghai")
    if now is None:
        return datetime.now(zone)
    return now.astimezone(zone) if now.tzinfo else now.replace(tzinfo=zone)


def model_context(now=None):
    """Supply facts, never a prewritten answer or a keyword-filtered shortlist."""
    current = shanghai_time(now)
    monday = current.date() - timedelta(days=current.weekday())
    calendar = {label: {"周" + day: (monday + timedelta(days=offset + index)).isoformat()
                        for index, day in enumerate(WEEKDAYS)}
                for label, offset in (("本周", 0), ("下周", 7), ("下下周", 14))}
    try:
        data = current_catalog(current)
        people = [{
            "name": p["name"], "intro": p["intro"], "expertise": p["expertise"],
            "campuses": p["campuses"], "modes": p["modes"],
            "daily_counts": [[d["date"], d["remaining"]] for d in p["daily_counts"]],
            "slots": [[s["date"], s["start"], s["end"], s.get("campus", ""), s.get("room", "")]
                      for s in p["slots"]],
        } for p in data["counselors"]]
        return {
            "available": True, "schedule_expired": data["schedule_expired"], "current_date": current.date().isoformat(), "calendar": calendar,
            "observed_on": data["observed_on"], "live": False,
            "source_url": data["source_url"], "guide_url": data["guide_url"],
            "booking_notes": data["booking_notes"],
            "field_notes": "daily_counts 为[日期,采集时余量]；slots 为[日期,开始,结束,校区,地点]。空值为未核验。所有时段和余量均为历史快照，不能确认当前可约或提交预约。",
            "counselors": people,
        }
    except (OSError, ValueError, KeyError, TypeError):
        # The model can still chat, but must disclose unavailable school data.
        return {"available": False, "live": False, "current_date": current.date().isoformat(),
                "notice": "本轮校方资料读取失败，不能提供具体老师、排班或余量，请引导到学校官网核实。"}


def snapshot_schedule(now=None):
    """Exact observed slots only; used for local simulations, never official writes."""
    data = catalog()
    current = shanghai_time(now)
    rows = []
    for person in data["counselors"]:
        for slot in person["slots"]:
            start = datetime.fromisoformat(f"{slot['date']}T{slot['start']}").replace(tzinfo=ZoneInfo("Asia/Shanghai"))
            if start <= current:
                continue
            identity = "|".join((person["name"], slot["date"], slot["start"], slot["end"]))
            rows.append({
                "id": "SCHOOL-SNAPSHOT-" + hashlib.sha256(identity.encode()).hexdigest()[:16],
                "person": person["name"], "calendar_date": slot["date"],
                "date": "周" + WEEKDAYS[start.weekday()], "time": slot["start"], "end": slot["end"],
                "location": " · ".join(filter(None, (slot.get("campus"), slot.get("room")))),
                "topic": person["expertise"], "full": slot.get("remaining", 1) == 0,
                "source_kind": "school_snapshot", "observed_on": data["observed_on"],
                "source_url": person["source_url"], "live": False,
            })
    return rows


def is_consultation_query(text):
    if re.search(r"不(?:想|打算|需要).{0,4}(?:预约|找.{0,5}(?:老师|咨询师))|暂不预约", text):
        return False
    if re.search(r"团辅|工作坊|功能室|挂号", text):
        return False
    return bool(("老师" in text and re.search(r"推荐|擅长|资料|简介|介绍|哪些|有谁|名单", text))
                or re.search(r"预约|排班|咨询师|心理咨询|心理中心|有号|号源|可约|能约|找.{0,6}老师.{0,6}(?:聊|谈)|老师.*(?:资料|擅长|介绍)", text)
                or any(p["name"] in text for p in catalog()["counselors"]))


def query(text="", filters=None, now=None):
    current = shanghai_time(now)
    data = current_catalog(current)
    today = current.date()
    filters = filters or {}
    picked = {k: str(filters.get(k) or "").strip()[:100] for k in ("name", "topic", "campus", "mode", "date")}
    for p in data["counselors"]:
        if p["name"] in text:
            picked["name"] = p["name"]
    for campus in ("闵行", "徐汇", "七宝", "临港"):
        if campus in text:
            picked["campus"] = campus + "校区"
    for term, mode in (("线上", "线上"), ("网络咨询", "线上"), ("线下", "线下")):
        if term in text:
            picked["mode"] = mode
    for terms, topic in ((r"学业|考试|学习|工作压力", "压力"), (r"人际|同学|亲密|感情", "关系"), (r"情绪|低落", "情绪"), (r"职业|未来|迷茫", "发展")):
        if re.search(terms, text):
            picked["topic"] = topic
            break
    explicit = re.search(r"(20\d{2}-\d{2}-\d{2})", text)
    month_day = re.search(r"(\d{1,2})月(\d{1,2})[日号]?", text)
    day = re.search(r"(下周|本周|这周|周|星期)([一二三四五六日天])", text)
    try:
        if picked["date"] and datetime.strptime(picked["date"], "%Y-%m-%d").date().isoformat() != picked["date"]:
            raise ValueError()
        if explicit:
            picked["date"] = datetime.strptime(explicit[1], "%Y-%m-%d").date().isoformat()
        elif month_day:
            picked["date"] = today.replace(month=int(month_day[1]), day=int(month_day[2])).isoformat()
        elif "明天" in text:
            picked["date"] = (today + timedelta(days=1)).isoformat()
        elif "今天" in text:
            picked["date"] = today.isoformat()
        elif day:
            weekday = WEEKDAYS.index(day[2].replace("天", "日"))
            delta = weekday - today.weekday()
            if day[1] == "下周":
                delta += 7
            elif day[1] not in ("本周", "这周") and delta < 0:
                delta += 7
            picked["date"] = (today + timedelta(days=delta)).isoformat()
    except ValueError:
        return {**data, "invalid_date": True, "counselors": [], "filters": picked, "reply": "日期格式有误，请使用例如 2026-12-18 的有效日期。", "live": False}
    matched = []
    for p in data["counselors"]:
        if picked["name"] and picked["name"] not in p["name"]:
            continue
        if picked["topic"] and picked["topic"] not in " ".join(p["topics"] + [p["expertise"], p["intro"]]):
            continue
        if picked["campus"] and picked["campus"] not in p["campuses"]:
            continue
        if picked["mode"] and picked["mode"] not in p["modes"]:
            continue
        counts = [d for d in p["daily_counts"] if not picked["date"] or d["date"] == picked["date"]]
        slots = [s for s in p["slots"] if not picked["date"] or s["date"] == picked["date"]]
        if picked["campus"]:
            slots = [s for s in slots if s.get("campus") == picked["campus"]]
        matched.append({**p, "daily_counts": counts, "slots": slots})
    notice = (f"校方资料快照，采集日期 {data['observed_on']}，非实时；已收录 {len(data['counselors'])} 位老师。"
              f"{data['coverage']} 最新名额和预约条件请以学校官网为准。")
    if data["schedule_expired"]:
        notice += "排班快照已过期，不能据此判断当前无号，请查看官网。"
    lines = [notice]
    if not matched:
        lines.append("当前资料中没有符合全部筛选条件的老师；这不代表学校没有合适的老师或没有号源。可清除筛选或进入学校官网查看完整名单。")
    # Keep conversational responses readable; the feature page retains every match.
    shown = sorted(matched, key=lambda p: not any(d["remaining"] > 0 and d["date"] >= today.isoformat() for d in p["daily_counts"]))[:8]
    for p in shown:
        lines.append(f"{p['name']}：{p['expertise']}。")
        if picked["date"]:
            counts = p["daily_counts"]
            if not counts:
                lines.append(f"资料未覆盖 {picked['date']}，无法判断当天是否有号。")
            else:
                lines.append(f"{counts[0]['date']}：采集时剩余 {counts[0]['remaining']} 个（老师当日合计），当前余号未核验。")
        else:
            available = [d for d in p["daily_counts"] if d["remaining"] > 0 and d["date"] >= today.isoformat()]
            lines.append("；".join(f"{d['date']} 采集时剩余 {d['remaining']} 个" for d in available) + "。当前余号未核验。" if available else "快照中没有未来日期的正余量记录，不能据此判断当前无号。")
        for s in p["slots"]:
            if s["date"] >= today.isoformat() or picked["date"]:
                lines.append(f"已记录时段：{s['date']} {s['start']}—{s['end']}，{s['campus'] or '校区待确认'}，{s['room'] or '具体地点待官网确认'}（快照）。")
        if not p["modes"]:
            lines.append("咨询方式尚未核验，请在官网确认。")
    if re.search(r"测评|问卷|流程|须知|怎么约|如何约|预约", text):
        lines.extend(data["booking_notes"])
    if len(matched) > len(shown):
        lines.append(f"共找到 {len(matched)} 位老师，以上展示前 {len(shown)} 位；完整资料请打开功能页查看，也可以继续提供姓名或关注主题缩小范围。")
    lines.append("可在「功能 → 咨询师资料与排班」点击「进入学校预约平台」，或在「交我办」搜索“心理咨询”办理。这里不会占用名额或替你提交预约。")
    return {**data, "counselors": matched, "filters": picked, "notice": notice,
            "reply": "\n".join(lines), "live": False, "checked_on": today.isoformat()}


def chat_result(text):
    result = query(text)
    return {"reply": result["reply"], "tool": {"kind": "school_consultation"},
            "consultation": result, "guidance": []}
