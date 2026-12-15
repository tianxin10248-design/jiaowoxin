"""Bounded, opt-in projection and evidence checks for personal reports."""
import json
import re

KINDS = {"mood", "moment", "summary", "score"}
SECTIONS = ("overview", "pattern", "growth", "next", "closing")


def require(ok):
    if not ok:
        raise ValueError("invalid reflection")


def prepare(data, clean, title=False):
    if title:
        require(set(data) == {"text"} and isinstance(data["text"], str) and 0 < len(data["text"]) <= 600)
        return "仅返回 JSON {\"title\":\"标题\"}。用6至12个汉字概括话题，避免人名、诊断和身份信息。", clean(data["text"]), []
    require(set(data) == {"days", "scope", "rows", "authorized"} and data["authorized"] is True)
    scope, rows = data["scope"], data["rows"]
    require(data["days"] in (7, 14, 30) and isinstance(scope, list) and 1 <= len(scope) <= 4)
    require(all(isinstance(k, str) and k in KINDS for k in scope))
    require(isinstance(rows, list) and 2 <= len(rows) <= 120)
    sources = []
    for row in rows:
        require(isinstance(row, dict) and set(row) == {"day", "kind", "text"})
        require(isinstance(row["kind"], str) and row["kind"] in scope)
        require(type(row["day"]) is int and 0 <= row["day"] < data["days"])
        require(isinstance(row["text"], str) and 0 < len(row["text"]) <= 600)
        sources.append(dict(day=row["day"], kind=row["kind"], text=clean(row["text"])))
    require(len({r["day"] for r in sources}) >= 2)
    prompt = """用第二人称写一份温暖、具体的中文成长报告。day 是距今天数，0 是今天。
只根据所给记录，不做诊断、因果推断、用药建议或编造经历。不引用身份信息。
输出 JSON 对象，键为 overview（近期经历和心情）、pattern（情境关联，仅描述有多天依据的共现）、
growth（具体努力和优势）、next（一至两条力所能及的小行动）、closing（专属寄语）。
每项为 {"text":"至多180字","refs":[0,1]}，refs 为支持这段话的原始记录零基序号，至少一个，至多六个。
pattern 必须引用两天以上的记录。资料不足时明确说明无法判断，不强行总结。"""
    return prompt, json.dumps({"days": data["days"], "records": sources}, ensure_ascii=False), sources


def parse(raw, sources):
    value = json.loads(raw.strip().removeprefix("```json").removesuffix("```"))
    require(isinstance(value, dict))
    if not sources:
        title = value.get("title")
        require(isinstance(title, str) and re.fullmatch(r"[\u3400-\u9fff]{6,12}", title))
        return {"title": title}
    result = {}
    for key in SECTIONS:
        item = value.get(key)
        require(isinstance(item, dict))
        text, refs = item.get("text"), item.get("refs")
        require(isinstance(text, str) and 0 < len(text.strip()) <= 300)
        require(not re.search(r"https?://|确诊|你患有|你有.{0,6}障碍|你必须|停药|服药|\d{7,}", text))
        require(isinstance(refs, list) and 1 <= len(refs) <= 6)
        require(all(type(i) is int and 0 <= i < len(sources) for i in refs))
        if key == "pattern" and len({sources[i]["day"] for i in refs}) < 2:
            text = "还没有足够的跨天记录来判断规律。"
        result[key] = {"text": text, "refs": list(dict.fromkeys(refs))}
    return {"sections": result}
