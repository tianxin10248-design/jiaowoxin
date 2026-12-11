"""Small, source-traceable lexical RAG; no external embedding service or chat log."""
import json
import math
import re
from collections import Counter
from pathlib import Path

KNOWLEDGE_PATH = Path(__file__).with_name("knowledge") / "psychology_core.json"
MAX_PASSAGES = 3
MAX_CONTEXT_CHARS = 5000  # Complete JSON, including source metadata; never truncate a boundary.
STOP = set("怎么 什么 为什么 可以 一个 这个 那个 一下 现在 觉得 知道 就是 自己 有点 真的 一直 但是 然后 还是 我们 你们 他们 没有 不是 不要 需要 希望 帮我 告诉 有什么 能不能 该怎么".split())
FOLLOWUP = re.compile(r"^(那|这样|这个|它|刚才|你说的|具体|怎么开始|怎么办|怎么做|还有|能举|可以举|为什么|好[的啊呀]?|嗯|愿意|可以试|试试看)")


def tokens(text):
    result = []
    for segment in re.findall(r"[\u4e00-\u9fff]+|[a-z0-9]+", text.lower()):
        pieces = [segment] if segment.isascii() else [segment[i:i + 2] for i in range(len(segment) - 1)]
        result.extend(p for p in pieces if p not in STOP)
    return result


def load_catalog(path=None):
    data = json.loads(Path(path or KNOWLEDGE_PATH).read_text(encoding="utf-8"))
    sources = {s["id"]: s for s in data["sources"]}
    seen = set()
    for entry in data["entries"]:
        if entry["id"] in seen or not entry["content"] or not entry["application_boundary"]:
            raise ValueError("Invalid knowledge entry")
        seen.add(entry["id"])
        if not entry["source_ids"] or any(i not in sources for i in entry["source_ids"]):
            raise ValueError("Missing knowledge provenance")
    return data


def retrieval_query(turns):
    # Never use assistant claims as retrieval evidence. Explicit new subjects win.
    student = [str(t.get("text", ""))[:2400] for t in turns if t.get("role") == "student"]
    if not student:
        return ""
    latest = student[-1].strip()
    if len(latest) <= 32 and FOLLOWUP.search(latest):
        return " ".join(student[-3:])
    return latest


def retrieve(turns, *, path=None, limit=MAX_PASSAGES):
    data = load_catalog(path)
    query = retrieval_query(turns).lower()
    qt = set(tokens(query))
    entries = data["entries"]
    docs = [Counter(tokens(e["title"] + " " + e["content"] + " " + " ".join(e["search_terms"]))) for e in entries]
    df = Counter(t for doc in docs for t in doc)
    avg = sum(sum(d.values()) for d in docs) / max(1, len(docs))
    ranked = []
    for entry, doc in zip(entries, docs):
        overlap = qt & doc.keys()
        aliases = [term for term in entry["search_terms"] if term.lower() in query]
        # A single incidental bigram is not adequate evidence of relevance.
        if not aliases and len(overlap) < 2:
            continue
        score = 0.0
        length = sum(doc.values())
        for term in overlap:
            idf = math.log(1 + (len(docs) - df[term] + .5) / (df[term] + .5))
            tf = doc[term]
            score += idf * tf * 2.2 / (tf + 1.2 * (.25 + .75 * length / max(1, avg)))
        score += min(3, len(aliases)) * 2.5
        if score >= 3.5:
            ranked.append((score, entry))
    ranked.sort(key=lambda pair: (-pair[0], pair[1]["id"]))
    source_map = {s["id"]: s for s in data["sources"]}
    selected, groups = [], set()
    for score, entry in ranked:
        if len(selected) >= min(MAX_PASSAGES, max(0, limit)):
            break
        if entry["dedup_group"] in groups:
            continue
        if score < ranked[0][0] * .5:
            continue
        selected.append({
            "id": entry["id"], "topic": entry["topic"], "title": entry["title"],
            "content": entry["content"], "application_boundary": entry["application_boundary"],
            "sources": [{k: source_map[i][k] for k in ("publisher", "title", "url", "section")}
                        for i in entry["source_ids"]],
            "retrieval_score": round(score, 3),
        })
        groups.add(entry["dedup_group"])
    return {"available": True, "version": data["version"], "review_status": data["review_status"],
            "method": "local_bm25_with_curated_search_terms", "passages": selected}


def model_context(turns):
    try:
        result = retrieve(turns)
        while len(json.dumps(result, ensure_ascii=False)) > MAX_CONTEXT_CHARS and result["passages"]:
            result["passages"].pop()
        return result
    except (OSError, ValueError, KeyError, TypeError):
        # Preserve model conversation, but do not fabricate supporting evidence.
        return {"available": False, "passages": [], "reason": "心理知识库暂时不可用"}
