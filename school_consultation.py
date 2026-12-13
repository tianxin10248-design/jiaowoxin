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


def _preferences(text, people, filters=None):
    filters = filters or {}
    picked = {k: str(filters.get(k) or "").strip()[:100] for k in ("name", "topic", "campus", "mode", "date")}
    for p in people:
        if p["name"] in text:
            picked["name"] = p["name"]
    for campus in ("闵行", "徐汇", "七宝", "临港"):
        if campus in text:
            picked["campus"] = campus + "校区"
    for term, mode in (("线上", "线上"), ("网络咨询", "线上"), ("线下", "线下")):
        if term in text:
            picked["mode"] = mode
    for terms, topic in ((r"学业|考试|学习|压力", "压力"), (r"人际|室友|同学关系|亲密|感情", "关系"),
                         (r"情绪|低落", "情绪"), (r"职业|未来|迷茫", "发展"), (r"适应", "适应")):
        if re.search(terms, text):
            picked["topic"] = topic
            break
    return picked


def _date_window(text, today, fallback=""):
    """Inclusive dates in Shanghai time. A bare 下周 means next Mon–Sun."""
    if fallback and datetime.strptime(fallback, "%Y-%m-%d").date().isoformat() != fallback:
        raise ValueError()
    explicit = re.search(r"(20\d{2}-\d{2}-\d{2})", text)
    month_day = re.search(r"(\d{1,2})月(\d{1,2})[日号]?", text)
    relative = re.search(r"今天|明天|后天", text)
    week_text = re.sub(r"个?(?:星期|礼拜|周)", "周", text)
    week = re.search(r"(下下|下|本|这)周([一二三四五六日天末])?|周([一二三四五六日天末])", week_text)
    if explicit:
        day = datetime.strptime(explicit[1], "%Y-%m-%d").date()
    elif month_day:
        day = today.replace(month=int(month_day[1]), day=int(month_day[2]))
    elif relative:
        day = today + timedelta(days=("今天", "明天", "后天").index(relative[0]))
    elif week:
        weekday = week[2] or week[3]
        monday = today - timedelta(days=today.weekday()) + timedelta(weeks={"下": 1, "下下": 2}.get(week[1], 0))
        if not weekday or weekday == "末":
            start = monday + timedelta(days=5 if weekday else 0)
            return start.isoformat(), (monday + timedelta(days=6)).isoformat()
        day = monday + timedelta(days=WEEKDAYS.index(weekday.replace("天", "日")))
        if not week[1] and day < today:
            day += timedelta(days=7)
    else:
        return fallback, fallback
    return day.isoformat(), day.isoformat()


def _select(people, picked, start, end):
    def within(row):
        return not start or start <= row["date"] <= end

    matched = []
    for p in people:
        if picked["name"] and picked["name"] not in p["name"]:
            continue
        if picked["topic"] and picked["topic"] not in " ".join(p["topics"] + [p["expertise"], p["intro"]]):
            continue
        if picked["campus"] and picked["campus"] not in p["campuses"]:
            continue
        if picked["mode"] and picked["mode"] not in p["modes"]:
            continue
        counts = [d for d in p["daily_counts"] if within(d)]
        slots = [s for s in p["slots"] if within(s) and s.get("remaining", 1) > 0 and
                 (not picked["campus"] or s.get("campus") == picked["campus"])]
        matched.append({**p, "daily_counts": counts, "slots": slots})
    return matched


def _coverage_note(people, start, end):
    """Check the whole schedule, independent of a student's topic or campus."""
    coverage = {d["date"] for p in people for d in p["daily_counts"] + p["slots"]}
    if not coverage:
        return "参考排班已过期，仍可查看老师资料。"
    if start:
        first, last = datetime.fromisoformat(start).date(), datetime.fromisoformat(end).date()
        days = [first + timedelta(days=i) for i in range((last - first).days + 1)]
        missing = [d.strftime("%m/%d") for d in days if d.isoformat() not in coverage]
        if len(missing) == len(days):
            return "参考排班未覆盖所选日期，无法判断是否有号。"
        if missing:
            return "参考排班未覆盖" + "、".join(missing) + "。"
    return ""


_SKIP = re.compile(r"团辅|工作坊|功能室|挂号|导师|任课老师|班主任|辅导员|(?:暂不|不用|别|不想|不需要|不要).{0,6}(?:预约|找老师|推荐|排班|咨询)")
_SEARCH = re.compile(r"推荐|擅长|资料|简介|介绍|哪[些位个]|有谁|名单|查找|帮我找|有没有合适|有合适")
_WHEN = re.compile(r"排班|号源|有号|有空|余号|余量|时段|可约|能约|可预约|什么时候|几点|空档")
_REFINE = re.compile(r"^(?:那|改成|换成|只看|我想看|看一下|还有)?(?:下下?个?|这|本)?"
                     r"(?:周|星期|礼拜|今天|明天|后天|闵行|徐汇|线上|线下|早上|上午|下午|晚上|擅长|\d{1,2}月|20\d\d-)")
_HOURS = {"上午": ("00:00", "12:00"), "早上": ("00:00", "12:00"),
          "下午": ("12:00", "18:00"), "晚上": ("18:00", "24:00")}


def chat_matches(turns, now=None):
    """Build a display-only attachment. Never append these rows to model turns."""
    texts = [t["text"].strip() for t in turns if t["role"] == "student"]
    if not texts or _SKIP.search(texts[-1]):
        return None
    current = shanghai_time(now)
    people = current_catalog(current)["counselors"]
    today = current.date()
    picked = None
    start = end = ""
    hours = None
    recent = texts[-4:]
    for index, text in enumerate(recent):
        named = any(p["name"] in text for p in people)
        direct = named or (re.search(r"咨询师|老师|心理咨询|心理中心", text) and
                           (_SEARCH.search(text) or _WHEN.search(text)))
        direct = direct or re.search(r"排班|有号|号源|余号|能约哪|可约时段", text)
        refine = picked and len(text) <= 32 and _REFINE.search(text)
        if _SKIP.search(text) or not (direct or refine):
            picked = None
            start = end = ""
            continue
        picked = _preferences(text, people, picked if refine else None)
        try:
            left, right = _date_window(text, today)
        except ValueError:
            if index == len(recent) - 1:
                return dict(period="", total=0, counselors=[], note="请核对日期后重新查询。")
            picked = None
            continue
        if left or not refine:
            start, end = left, right
        selected = [span for word, span in _HOURS.items() if word in text]
        if selected or not refine:
            hours = selected
    if not picked:
        return None
    period = start if start == end else f"{start} 至 {end}"
    matched = _select(people, picked, start, end)
    needs_time = bool(start or hours or _WHEN.search(texts[-1]))
    coverage_note = _coverage_note(people, start, end)
    notes = [coverage_note] if coverage_note else []
    if not matched:
        notes.append("未找到符合筛选条件的资料，可更换主题或校区。")
    rows = []
    for person in matched:
        slot = min((s for s in person["slots"] if not hours or
                    any(begin <= s["start"] < finish for begin, finish in hours)),
                   key=lambda s: (s["date"], s["start"]), default=None)
        if not slot and needs_time and not picked["name"]:
            continue
        description = person["expertise"]
        if not description or description.startswith("官网未单列"):
            intro = person["intro"].strip()
            description = "简介 · " + intro[:60] + ("…" if len(intro) > 60 else "")
        rows.append(dict(name=person["name"], description=description,
                         source_url=person["source_url"],
                         slot={k: slot.get(k, "") for k in ("date", "start", "end", "campus")} if slot else None))
    if needs_time and not any(row["slot"] for row in rows) and not notes:
        notes.append("未查到对应的后续时段，不代表当前无号。")
    rows.sort(key=lambda row: (row["slot"] is None, (row["slot"] or {}).get("date", ""),
                               (row["slot"] or {}).get("start", "")))
    return dict(period=period, counselors=rows[:3], note="".join(notes), total=len(rows))


def query(text="", filters=None, now=None):
    current = shanghai_time(now)
    data = current_catalog(current)
    verified_modes = sorted({mode for person in data["counselors"] for mode in person["modes"]
                             if mode in ("线上", "线下")})
    unknown_modes = sum(not any(mode in ("线上", "线下") for mode in person["modes"])
                        for person in data["counselors"])
    data = {**data, "directory_total": len(data["counselors"]),
            "available_modes": verified_modes, "filter_options": {"modes": verified_modes}, "unverified_counts": {"mode": unknown_modes}}
    today = current.date()
    picked = _preferences(text, data["counselors"], filters)
    try:
        start, end = _date_window(text, today, picked["date"])
        picked["date"] = start if start == end else ""
    except ValueError:
        return {**data, "invalid_date": True, "counselors": [], "filters": picked, "reply": "日期格式有误，请使用例如 2026-12-18 的有效日期。", "live": False}
    matched = _select(data["counselors"], picked, start, end)
    schedule_note = _coverage_note(data["counselors"], start, end)
    if start:
        # Daily totals span campuses and can include slots already in the past.
        matched = [p for p in matched if p["slots"]]
        if not matched and not schedule_note:
            schedule_note = "所选条件下暂无可展示的后续参考时段，请到学校平台核实最新名额。"
    notice = (f"校方资料快照，采集日期 {data['observed_on']}，非实时；已收录 {len(data['counselors'])} 位老师。"
              f"{data['coverage']} 最新名额和预约条件请以学校官网为准。")
    if data["schedule_expired"]:
        notice += "排班快照已过期，不能据此判断当前无号，请查看官网。"
    if picked["mode"] and not verified_modes:
        notice += "现有资料尚未核验线上或线下咨询方式，无法确认哪些老师符合此条件；请清除咨询方式筛选后查看资料。"
    lines = [notice]
    if start and schedule_note:
        lines.append(schedule_note)
    elif not matched:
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
    return {**data, "counselors": matched, "filters": picked, "notice": notice, "schedule_note": schedule_note,
            "reply": "\n".join(lines), "live": False, "checked_on": today.isoformat()}


def chat_result(text):
    result = query(text)
    return {"reply": result["reply"], "tool": {"kind": "school_consultation"},
            "consultation": result, "guidance": []}
