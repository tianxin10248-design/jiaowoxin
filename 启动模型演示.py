import errno
import json
import os
import re
import socket
import subprocess
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler

from jiaowoxin_workflow import OPENJIUWEN_AVAILABLE, BookingWorkflowError, run_support_workflow
from model_settings import allowed_endpoint, load_model_config
from psychology_knowledge import model_context as psychology_context
from school_consultation import query as query_consultation, model_context as consultation_context
import campus_resources


def chat_model(base_url, model):
    if model == "deepseek-reasoner" and urlsplit(base_url).hostname == "models.sjtu.edu.cn":
        return "deepseek-chat"
    return model


PAGE = Path(__file__).with_name("心理中心智能体交互原型.html")


def startup_config():
    if os.getenv("JWX_PREVIEW_ONLY") == "1":
        return {"base_url": "", "model": "", "key": ""}
    try:
        config = load_model_config()
        if not allowed_endpoint(config["base_url"]):
            raise ValueError()
        config["model"] = chat_model(config["base_url"], config["model"])
        return config
    except (OSError, ValueError):
        print("模型已停用，请维护人员检查私密配置格式、权限和 LLM_ALLOWED_BASE_URL。", flush=True)
        return {"base_url": "", "model": "", "key": ""}


MODEL_CONFIG = startup_config()
CONFIG_LOCK = Lock()
try:
    MODEL_TIMEOUT = int(os.getenv("LLM_TIMEOUT_SECONDS", "").strip() or "90")
    if MODEL_TIMEOUT <= 0:
        raise ValueError()
except ValueError:
    MODEL_TIMEOUT = 90
    print("LLM_TIMEOUT_SECONDS 应为正整数，已使用默认值 90 秒。", flush=True)
RISK_SIGNAL = re.compile(r"自杀|轻生|自残|伤害自己|想死|不想活|活不下去|结束(?:自己|我的)?生命|割腕|跳楼|吞了.{0,6}(?:药|药片)|(?:无法|不能|没法)保证(?:我)?自己(?:的)?安全")
RISK_NEGATION = re.compile(
    r"(?:没(?:有)?|不会|并非|不是|并不|无|从未|不存在|不再|不曾|不)"
    r"(?:任何|过)?(?:想(?:要|过|着)?|打算|计划|准备|要|会|有)?(?:再|去|的|要)?$"
)
OTHER = r"(?:他|她|室友|舍友|同学|朋友|同伴|同桌|同事|家人|哥哥|姐姐|弟弟|妹妹|妈妈|爸爸|有人|别人|对方|来访者|同寝的人)"
# Carry an explicit subject across one comma, only for a continuation of a report.
OTHER_CLAUSE = re.compile(
    r"(?:^|[，,。！？；\n])(?:我(?:的|有一?个)?)?" + OTHER + r"[^，,。！？；\n我]{0,28}[，,]$"
)
REPORT_CONTINUATION = re.compile(
    r"^(?:这几天|最近|刚才|刚刚|现在|一直|还|总是)*"
    r"(?:说|表示|提到|告诉我|发消息说|有|出现)(?:自己|他|她|很|有|想|要|过|了|：|:)*$"
)
REPORT = re.compile(OTHER + r"[^，,。！？；\n]{0,12}?(?:说|喊|告诉我|跟我讲|发消息|发来|写道|提到|表示|问我)(?:道|过|了)?[：:,，\s]*$")
SELF_REPORT = re.compile(r"我(?:刚刚|已经|之前|也)?(?:向|对|和|跟|告诉|问|给|被|因为)" + OTHER)
REPORTED_AFTER = re.compile(r"^[，,。]?(?:这句(?:话)?)?是(?:我(?:的)?)?" + OTHER + r"(?:跟我|对我)?说")
SAME_NOW = re.compile(
    r'^[了的”」』"’。！\s]*(?:念头|想法)?[，,。；\s]*(?:但是|但|其实|可是)?'
    r'(?:(?P<self>我(?:自己|现在)?也(?:一样|是这样|有这种想法)|我现在(?:又|也|却)?有了)|现在(?:又|也|却)?有了)'
)
QUOTED = re.compile(r'“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|‘[^’]*’')
GENERAL = re.compile(r"科普|论文|新闻|报道|小说|电影|电视剧|剧情|台词|歌词|文中|课堂|课上|教材|引用|举例|翻译|预防|什么是|如何理解")
DISCUSSION = re.compile(r"(?:科普|介绍|讨论|谈论|写一篇|研究|讲解|预防|避免|关于|什么是|如何理解|翻译|如何看待|怎么看待|举例|解释)(?:一下|有关|有关的|青少年|学生|大学生|校园|有关大学生)?$")
PAST = re.compile(r"以前|曾经|过去|当年|那时候|那时|当时|去年|小时候|几年前|之前|曾有|曾想")
CURRENT = re.compile(r"现在|此刻|眼下|今晚|今天|正在|又想|仍然|还是想|依然|刚刚")
URGENT_SUPPORT_REPLY = (
    "谢谢你告诉我。如果你现在可能伤害自己或已经受伤，请立即联系当地医疗急救（120），"
    "并尽量请身边可信任的人过来陪你。你也可以立即打开下方的 24 小时心理热线入口获取人工帮助。"
)


def support_route(text):
    """Route individual mentions, not whole messages. A current self-report wins."""
    text = re.sub(r'[ \t\u3000]', '', text)
    # A listener is not necessarily the speaker ("我跟室友说…").
    text = SELF_REPORT.sub("我", text)
    quotes = list(QUOTED.finditer(text))
    route = "chat"
    for match in RISK_SIGNAL.finditer(text):
        before = text[:match.start()]
        after = text[match.end():]
        prefix = re.split(r"[，,。！？!?；;\n”」』]|但是|不过|可是|但", before)[-1]
        # "以前没有…现在有了" changes the time, not necessarily the speaker.
        current = SAME_NOW.search(after)
        denied = RISK_NEGATION.search(prefix) and not re.search(r"忍不住|控制不住|不能保证|无法保证|不确定|不敢保证|怕自己", prefix)
        if denied and not (current and "有了" in current[0]):
            continue
        if current and current["self"]:
            return "urgent"
        quote = next((q for q in quotes if q.start() < match.start() < q.end()), None)
        attribution = text[:quote.start()] if quote else before
        # A quote alone can be a personal disclosure. Only use an attributed
        # quotation or explicit discussion as evidence for a different speaker.
        if quote and (REPORT.search(attribution) or REPORTED_AFTER.search(text[quote.end():])):
            route = "support"
            continue
        if (quote and GENERAL.search(re.split(r"[，,。！？\n]", attribution)[-1])) or (
            DISCUSSION.search(prefix) or re.match(r"预防|的定义|是什么意思|率|干预课程|这个词|的新闻", after)
        ):
            continue
        # Restrict attribution to the relevant clause. "我也…" starts a new
        # disclosure even if the other person was mentioned in the same clause.
        subject = re.sub(r"(?:跟|向|对|告诉|问|给)我", "", prefix)
        other = list(re.finditer(OTHER, subject))
        if re.search(r"(?:如何|怎么)(?:帮助?|支持|安慰|劝)(?:有|想要|想)?$", prefix):
            route = "support"
            continue
        speaker = prefix.rfind("我")
        clause_start = len(before) - len(prefix)
        if OTHER_CLAUSE.search(before[:clause_start]) and REPORT_CONTINUATION.fullmatch(attribution[clause_start:]):
            route = "support"
            continue
        reporting = REPORT.search(attribution) or REPORT.search(before[:clause_start + max(0, speaker)])
        if (other and other[-1].start() > subject.rfind("我")) or (
            reporting and not re.search(r"我(?:也|自己|本人|却|反而)", prefix)
        ):
            route = "support"
            continue
        past = PAST.search(prefix)
        if past and not current and not CURRENT.search(prefix[past.end():]):
            if not re.search(r"现在(?:已经)?(?:没有了?|没了|安全了|没事了|不会了)", after[:20]):
                route = "support"
            continue
        return "urgent"
    return route


def is_urgent_risk(text):
    return support_route(text) == "urgent"


def hotline_url():
    value = os.getenv("JIAOWOXIN_HOTLINE_URL", "").strip()
    if re.fullmatch(r"tel:\+?\d[\d-]{2,25}", value):
        return value
    try:
        parsed = urlsplit(value)
    except ValueError:
        return ""
    if parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password:
        return value
    return ""



def configured():
    return bool(MODEL_CONFIG["base_url"] and MODEL_CONFIG["model"] and MODEL_CONFIG["key"])


class NoModelRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


BOOKING_DAYS = ("全部", "周一", "周二", "周三", "周四", "周五", "周六", "周日")
HTTP_FAILURES = {
    400: "模型服务拒绝了请求（HTTP 400）。请确认 API 地址和模型支持 Chat Completions。",
    401: "模型服务未接受当前 API Key（HTTP 401）。请检查 Key 是否有效以及是否与接口地址匹配。",
    402: "模型服务报告额度或付款问题（HTTP 402）。请检查订阅和可用额度。",
    403: "模型服务拒绝了访问（HTTP 403）。请检查订阅、模型权限或接口的客户端限制。",
    404: "模型服务找不到接口或模型（HTTP 404）。请核对 API 基础地址和模型 ID。",
    429: "模型服务触发了用量或频率限制（HTTP 429）。请检查额度或稍后重试。",
}
SUPPORT_CATALOG = {
    "graduation": "心理中心团辅招募",
    "personality": "大五人格自评（IPIP 50）",
    "anxiety": "焦虑症状自评（GAD-7）",
    "mood": "抑郁症状自评（PHQ-9）",
}
PROMPT = (Path(__file__).parent / "prompts" / "chat.md").read_text(encoding="utf-8").strip()


def student_question(draft):
    """Only offer a complete question that the student can send verbatim."""
    if not isinstance(draft, str):
        return None
    text = draft.strip()
    if not re.fullmatch(r"[^。！？!?\r\n<>]{1,119}[？?]", text):
        return None
    # “你能帮我…？” is student-led. “你愿意跟我说说吗？” and
    # subjectless intake questions should stay out of the one-click sender.
    compact = re.sub(r"\s+", "", text)
    if not re.search(r"我(?!们)", compact) or re.search(r"(?:和|跟|向|对)我(?:说说|讲讲|分享|描述)", compact):
        return None
    remaining = re.sub(
        r"[你您](?=(?:可不可以|能不能|可以|能否|能|会)?(?:帮|教|陪|给|告诉|建议|带|为|觉得)我)", "", compact)
    if re.search(r"[你您]|^(?:助手|咨询师|学生)[：:]|^我们", remaining):
        return None
    return text


def clean_guidance(items, *, reply="", previous=""):
    if not isinstance(items, list):
        return []
    result = []
    seen = set()

    def normalized(text):
        return re.sub(r"[\s，,。！？!?]+", "", text)

    answered = normalized(reply)
    asked = normalized(previous)
    for item in items[:8]:
        if not isinstance(item, dict):
            continue
        if item.get("kind") == "recommend":
            resource = item.get("id")
            if not isinstance(resource, str) or resource not in SUPPORT_CATALOG:
                continue
            key = ("recommend", resource)
            card = {"kind": "recommend", "id": resource}
        elif item.get("kind") == "explore":
            draft = student_question(item.get("draft"))
            if not draft:
                continue
            question = normalized(draft)
            if question in answered or question in asked:
                continue
            key = ("explore", question)
            card = {"kind": "explore", "draft": draft}
        else:
            continue
        if key not in seen:
            seen.add(key)
            result.append(card)
        if len(result) == 2:
            break
    return result


def run_tool(action, text):
    if action == "slots":
        return {"kind": "slots"}
    if action in ("activities", "medical", "human"):
        return {"kind": action}
    return None


def clean_reply(reply):
    reply = reply.strip()
    # Match whole filler sentences at the end so substantive replies stay intact.
    filler = (
        r"(?:如果)?(?:你)?(?:现在)?(?:暂时)?不想(?:展开(?:说)?|细说|说|多说)(?:的话)?"
        r"\s*[，,]?\s*也(?:没关系|没有关系|没事|可以)"
        r"|(?:你)?(?:也)?可以(?:自己|自行|自由)?选择(?:说不说|要不要(?:说|展开|回答)|是否(?:说|展开|回答))"
        r"|(?:你)?(?:也)?可以只说你愿意说的部分"
    )
    return re.sub(rf"(?<=[。！？!?\n])(?:\s*(?:{filler})[。！!]*)+$", "", reply).rstrip()


OBJECT_START = re.compile(r'^\s*(?:\x60\x60\x60(?:json)?\s*)?\{', re.IGNORECASE)
JSON_STRING_PREFIX = re.compile(r'(?:[^"\\\x00-\x1f]|\\(?:u[0-9a-fA-F]{4}|["\\/bfnrt]))*')
JSON_FIELD = re.compile(r'\s*"([a-z]+)"\s*:\s*')
JSON_SEPARATOR = re.compile(r'\s*,')
JSON_DECODER = json.JSONDecoder()


def reply_start(content):
    start = OBJECT_START.match(content)
    if not start:
        return None
    offset = start.end()
    while field := JSON_FIELD.match(content, offset):
        offset = field.end()
        if field[1] == "reply":
            return offset + 1 if content[offset:offset + 1] == '"' else None
        try:
            _, end = JSON_DECODER.raw_decode(content, offset)
        except ValueError:
            return None
        separator = JSON_SEPARATOR.match(content, end)
        if not separator:
            return None
        offset = separator.end()
    return None


def parse_chat_answer(content):
    if not isinstance(content, str) or not content.strip():
        raise ValueError("Empty model reply")
    content = content.strip()
    fence = re.match(r'^```(?:json)?[ \t]*\r?\n', content, re.IGNORECASE)
    if fence:
        content = content[fence.end():].removesuffix("```").strip()
    try:
        answer = json.loads(content)
    except json.JSONDecodeError:
        start = reply_start(content)
        if start is not None:
            reply, _ = JSON_DECODER.raw_decode(content, start - 1)
            return {"reply": reply}
        if not content or content.startswith(("{", "[", '"', "<")) or "```" in content:
            raise
        return {"reply": content}
    if isinstance(answer, str):
        return {"reply": answer}
    if not isinstance(answer, dict):
        raise ValueError("Unexpected model reply type")
    return answer


def validated_chat_facts(facts, turns):
    if not isinstance(facts, list) or len(facts) != 3:
        return None
    student_ids = {turn["id"] for turn in turns if turn["role"] == "student"}
    clean = []
    for item in facts:
        if not isinstance(item, dict):
            return None
        text, sources = item.get("text"), item.get("sources")
        if not isinstance(text, str) or not isinstance(sources, list):
            return None
        ids = list(dict.fromkeys(i for i in sources if type(i) is int and i in student_ids))
        clean.append({"text": text.strip()[:600] if ids else "", "sources": ids})
    return clean


def validate_reply_text(reply):
    if len(reply) > 1200 or re.search(r"<\s*/?\s*(?:think|analysis|reasoning)(?![a-z0-9_])", reply, re.I):
        raise ValueError("Invalid model reply")


def model_stream(response, emit):
    chunks = []
    size = 0
    displayed = ""
    start = None
    reply_finished = False
    for line in response:
        if not line.startswith(b"data:"):
            continue
        data = line[5:].strip()
        if data == b"[DONE]":
            break
        frame = json.loads(data)
        choices = frame.get("choices") or []
        if not choices:
            continue
        delta = choices[0].get("delta", {}).get("content")
        if not isinstance(delta, str) or not delta:
            continue
        size += len(delta)
        if size > 24000:
            raise ValueError("Model response too long")
        chunks.append(delta)
        if reply_finished:
            continue
        content = "".join(chunks)
        if start is None:
            start = reply_start(content)
        if start is None:
            continue
        fragment = JSON_STRING_PREFIX.match(content, start)
        reply_finished = content[fragment.end():fragment.end() + 1] == '"'
        reply = json.loads('"' + fragment.group() + '"')
        validate_reply_text(reply)
        # Withhold an unfinished tag even if its name spans several frames.
        if reply.rfind("<") > reply.rfind(">"):
            reply = reply[:reply.rfind("<")]
        reply = reply.lstrip()
        if len(reply) > len(displayed):
            emit({"type": "delta", "text": reply[len(displayed):]})
            displayed = reply
    return "".join(chunks)


def generate(turns, emit=None, *, directory=None, completion=None):
    with CONFIG_LOCK:
        config = MODEL_CONFIG.copy()
    conversation = [
        {**turn, "text": clean_reply(turn["text"])} if turn["role"] == "assistant" else turn
        for turn in turns
    ]
    context = {"conversation": conversation, "school_consultation": consultation_context() if directory is None else directory,
               "psychology_knowledge": psychology_context(turns)}
    latest = turns[-1]["text"]
    navigate = (support_route(latest) == "chat" and not campus_resources.DECLINE.search(latest)
                and not context["school_consultation"].get("local_lookup"))
    if navigate:
        context["campus_services"] = campus_resources.model_context(latest)
    payload = {
        "model": config["model"],
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": PROMPT},
            {"role": "user", "content": json.dumps(context, ensure_ascii=False, separators=(",", ":"))},
        ],
    }
    answer = parse_chat_answer((completion or request_completion)(config, payload, emit))
    reply = answer.get("reply")
    if not isinstance(reply, str) or not reply.strip():
        raise ValueError("Invalid model response")
    validate_reply_text(reply)
    result = {"reply": clean_reply(reply), "tool": run_tool(answer.get("action"), turns[-1]["text"]),
              "guidance": clean_guidance(answer.get("guidance"), reply=reply, previous=turns[-1]["text"])}
    if navigate and answer.get("action") != "slots":
        resources = campus_resources.lookup(latest, answer.get("resources"))
        if resources:
            result["resources"] = resources
    facts = validated_chat_facts(answer.get("facts"), turns)
    if facts is not None:
        result["facts"] = facts
    return result


def request_completion(config, payload, emit=None, timeout=MODEL_TIMEOUT):
    if not allowed_endpoint(config["base_url"]):
        raise ValueError("未确认的模型接收方")
    if emit:
        payload["stream"] = True
    if urlsplit(config["base_url"]).hostname == "api.deepseek.com":
        payload["thinking"] = {"type": "disabled"}
    headers = {"Content-Type": "application/json"}
    if config["key"]:
        headers["Authorization"] = f"Bearer {config['key']}"
    request = Request(config["base_url"] + "/chat/completions", json.dumps(payload).encode(), headers)
    with build_opener(NoModelRedirect()).open(request, timeout=timeout) as response:
        if emit and response.headers.get_content_type() == "text/event-stream":
            return model_stream(response, emit)
        return json.load(response)["choices"][0]["message"]["content"]


ASSESSMENT_GUIDES = {
    "phq9": "PHQ-9 抑郁症状自评",
    "gad7": "GAD-7 焦虑症状自评",
    "ipip50": "IPIP 50 大五人格",
    "onet60": "O*NET 60 职业兴趣",
    "orvis": "ORVIS 职业兴趣",
}
ASSESSMENT_PROMPT = (
    "为大学生撰写通用量表阅读指南。只输出一个 JSON 对象，逐字保留输入的所有英文小写键，"
    "禁止改用数字序号或量表全名作为键。将每个值替换为对应量表约80字的指南字符串。"
    "各项说明分数代表什么，给一个如何看结果的具体例子。使用简体中文。"
    "PHQ-9与GAD-7只说明近两周的自评与筛查用途；勿诊断、判断风险、给治疗或用药建议。"
    "人格分反映自述倾向，兴趣分反映活动偏好，不代表能力。"
    "勿假设任何个人分数、答案或经历，不推断人格类型或推荐特定职业。"
)


def _parse_assessment_guides(content):
    if not isinstance(content, str):
        raise ValueError("Missing assessment guides")
    content = content.strip()
    if content.startswith("\x60\x60\x60") and content.endswith("\x60\x60\x60"):
        content = content.partition("\n")[2].removesuffix("```").strip()
    answer = json.loads(content)
    if not isinstance(answer, dict) or set(answer) != set(ASSESSMENT_GUIDES):
        raise ValueError("Invalid assessment guides")
    if any(not isinstance(text, str) or not text.strip() for text in answer.values()):
        raise ValueError("Empty assessment guide")
    return {key: text.strip()[:500] for key, text in answer.items()}


def generate_assessment_guides(*, completion=None):
    with CONFIG_LOCK:
        config = MODEL_CONFIG.copy()
    keys = json.dumps(list(ASSESSMENT_GUIDES))
    prompt = ASSESSMENT_PROMPT + "必须使用的键为" + keys + "。"
    # A numbered response is ambiguous. Retry the public titles once, never
    # guess which scale an entry belongs to or replay the previous response.
    for attempt in range(2):
        payload = {"model": config["model"], "temperature": 0.2, "messages": [
            {"role": "system", "content": prompt},
            {"role": "user", "content": json.dumps(ASSESSMENT_GUIDES, ensure_ascii=False)},
        ]}
        content = (completion or request_completion)(config, payload, timeout=min(MODEL_TIMEOUT, 35))
        try:
            return _parse_assessment_guides(content)
        except ValueError:
            if attempt:
                raise
            prompt += "上次格式不符，请检查每个键，勿使用 1、2 等序号。"


class Handler(BaseHTTPRequestHandler):
    def local_request(self):
        host = self.headers.get("Host", "")
        allowed = f"127.0.0.1:{self.server.server_port}"
        origin = self.headers.get("Origin", "")
        return host == allowed and (not origin or origin == f"http://{allowed}")

    def send_json(self, status, data):
        self.send_bytes(status, "application/json; charset=utf-8", json.dumps(data).encode())

    def send_bytes(self, status, content_type, data):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.local_request():
            self.send_json(403, {"error": "请从应用窗口访问本机服务。"})
            return
        if self.path == "/":
            self.send_bytes(200, "text/html; charset=utf-8", PAGE.read_bytes())
        elif self.path == "/api/status":
            self.send_json(200, {"configured": configured(), "offline": not configured(), "resources": campus_resources.CATALOG,
                                 "model": MODEL_CONFIG["model"], "hotline_url": hotline_url()})
        elif self.path == "/api/school-consultation":
            try:
                self.send_json(200, query_consultation())
            except (OSError, ValueError, KeyError, TypeError):
                self.send_json(503, {"error": "校方资料暂时无法读取，请前往学校官网查看。"})
        else:
            self.send_json(404, {})

    def body_length(self):
        values = self.headers.get_all("Content-Length", [])
        if len(values) != 1 or not re.fullmatch(r"[0-9]{1,10}", values[0]):
            return 0
        return int(values[0])

    def explain_assessment(self):
        try:
            length = self.body_length()
            if self.headers.get_content_type() != "application/json" or not 0 < length <= 1024:
                raise ValueError()
            if json.loads(self.rfile.read(length)) != {}:
                raise ValueError()
        except (ValueError, TypeError):
            self.send_json(400, {"error": "AI 解读请求格式有误。"})
            return
        if not configured():
            self.send_json(503, {"error": "AI 解读服务尚未就绪，请联系维护人员检查服务端配置。"})
            return
        try:
            explanations = generate_assessment_guides()
        except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError):
            self.send_json(502, {"error": "AI 暂时无法解读。可以查看页面现有说明，或稍后重试。"})
            return
        self.send_json(200, {"explanations": explanations})

    def do_POST(self):
        if not self.local_request():
            self.send_json(403, {"error": "请从应用窗口访问本机服务。"})
            return
        if self.path == "/api/school-consultation/query":
            try:
                length = self.body_length()
                if self.headers.get_content_type() != "application/json" or not 0 < length <= 8000:
                    raise ValueError()
                payload = json.loads(self.rfile.read(length))
                text = payload.get("text", "")
                filters = payload.get("filters", {})
                if (not isinstance(text, str) or len(text) > 1200 or not isinstance(filters, dict)
                        or any(v is not None and not isinstance(v, str) for v in filters.values())):
                    raise ValueError()
            except (ValueError, TypeError, AttributeError):
                self.send_json(400, {"error": "查询格式有误。"})
                return
            try:
                result = query_consultation(text, filters)
                if result.get("invalid_date"):
                    self.send_json(400, {"error": result["reply"]})
                else:
                    self.send_json(200, result)
            except (OSError, ValueError, KeyError, TypeError):
                self.send_json(503, {"error": "校方资料暂时无法读取，请前往学校官网查看。"})
            return
        if self.path == "/api/assessment/explain":
            self.explain_assessment()
            return
        if self.path not in ("/api/chat", "/api/chat/stream"):
            self.send_json(404, {})
            return
        length = self.body_length()
        if self.headers.get_content_type() != "application/json" or not 0 < length <= 128000:
            self.send_json(400, {"error": "请求格式有误或对话过长。"})
            return
        try:
            payload = json.loads(self.rfile.read(length))
            turns = payload["turns"]
            if not isinstance(turns, list) or not 1 <= len(turns) <= 24:
                raise ValueError()
            for turn in turns:
                if type(turn["id"]) is not int or turn["role"] not in ("student", "assistant"):
                    raise ValueError()
                limit = 1200 if turn["role"] == "student" else 16000
                if not isinstance(turn["text"], str) or not turn["text"].strip() or len(turn["text"]) > limit:
                    raise ValueError()
                # Directory replies can be long; keep model history bounded.
                turn["text"] = turn["text"][:1200]
            if len({turn["id"] for turn in turns}) != len(turns) or turns[-1]["role"] != "student":
                raise ValueError()
        except (ValueError, TypeError, KeyError):
            self.send_json(400, {"error": "请求格式有误。"})
            return
        stream = self.path.endswith("/stream")
        if stream:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True

        started = time.monotonic()
        first_text = None

        def emit(data):
            nonlocal first_text
            if data["type"] == "delta" and first_text is None:
                first_text = time.monotonic() - started
            self.wfile.write(json.dumps(data).encode("utf-8") + b"\n")
            self.wfile.flush()

        def send_result(result, error=False):
            if stream:
                emit({"type": "error", **result} if error else {"type": "final", "result": result})
            else:
                self.send_json(502 if error else 200, result)

        live = configured()
        route = support_route(turns[-1]["text"])
        urgent = route == "urgent"
        try:
            if urgent:
                if stream:
                    emit({"type": "delta", "text": URGENT_SUPPORT_REPLY})
                send_result({"reply": URGENT_SUPPORT_REPLY, "hotline": True, "tool": None, "guidance": []})
                return
            if route == "support" and stream:
                # Display a neutral help option even while the model is pending.
                emit({"type": "support"})
            if live:
                result = run_support_workflow(lambda: generate(turns, emit if stream else None))
                result["hotline"] = route == "support"
            else:
                send_result({"error": "对话服务尚未就绪，请联系维护人员检查服务端模型配置。"}, error=True)
                return
            send_result(result)
        except (BrokenPipeError, ConnectionResetError):
            return
        except BookingWorkflowError:
            print("openJiuwen | 工作流调用失败", flush=True)
            send_result({"error": "对话服务暂时不可用，请稍后重试。"}, error=True)
        except HTTPError as error:
            detail = HTTP_FAILURES.get(error.code, f"模型服务返回 HTTP {error.code}。请稍后重试或检查服务状态。")
            error.close()
            send_result({"error": detail}, error=True)
        except (TimeoutError, URLError) as error:
            if isinstance(error, TimeoutError) or isinstance(getattr(error, "reason", None), TimeoutError):
                detail = f"模型接口在 {MODEL_TIMEOUT} 秒内没有返回完整回复。请查看启动窗口中的耗时，并核对接口地址与模型服务状态。"
            else:
                detail = "本地服务无法连接模型接口。请检查网络和 API 地址。"
            send_result({"error": detail}, error=True)
        except OSError:
            send_result({"error": "读取模型回复时连接中断。请稍后重试。"}, error=True)
        except (ValueError, KeyError, IndexError, TypeError, AttributeError) as error:
            print(f"模型响应解析失败 | {type(error).__name__}", flush=True)
            send_result({"error": "这次没有收到可读的回复，请重试。"}, error=True)
        finally:
            if live and not urgent:
                total = time.monotonic() - started
                visible = f"{first_text:.1f} 秒" if first_text is not None else "未收到分段正文"
                print(f"模型响应 | 首段正文：{visible} | 整轮：{total:.1f} 秒", flush=True)

    def log_message(self, *_):
        pass


def open_application(url):
    if os.getenv("JIAOWOXIN_WINDOW") == "1" and os.name == "nt":
        for variable in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
            folder = os.getenv(variable)
            if not folder:
                continue
            edge = Path(folder) / "Microsoft" / "Edge" / "Application" / "msedge.exe"
            if edge.is_file():
                try:
                    subprocess.Popen([str(edge), f"--app={url}"])
                    return
                except OSError:
                    break
    webbrowser.open(url)


class LocalApplicationServer(ThreadingHTTPServer):
    def server_bind(self):
        if os.name == "nt":
            # Windows otherwise permits multiple HTTP servers to listen on the same port.
            self.allow_reuse_address = False
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def bind_local_application():
    configured_port = os.getenv("DEMO_PORT")
    if configured_port is not None:
        return LocalApplicationServer(("127.0.0.1", int(configured_port)), Handler)
    for port in (8765, 8766):
        try:
            return LocalApplicationServer(("127.0.0.1", port), Handler)
        except OSError as exc:
            if exc.errno != errno.EADDRINUSE and getattr(exc, "winerror", None) not in (10013, 10048):
                raise
    return LocalApplicationServer(("127.0.0.1", 0), Handler)


if __name__ == "__main__":
    with bind_local_application() as server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"交我心应用 {url} | 模型{'已配置' if configured() else '未就绪，请检查服务端私密配置'}", flush=True)
        print(f"openJiuwen | {'支持对话工作流已启用' if OPENJIUWEN_AVAILABLE else '未安装，请使用 Python 3.11–3.13 安装 requirements.txt'}", flush=True)
        if os.getenv("DEMO_NO_BROWSER") != "1":
            open_application(url)
        server.serve_forever()
