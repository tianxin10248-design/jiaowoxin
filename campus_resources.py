"""SJTU service directory. Keep contact details out of model output and chat history."""
import json
from pathlib import Path
import re


CATALOG = json.loads(Path(__file__).with_suffix(".json").read_text(encoding="utf-8"))
BY_ID = {item["id"]: item for item in CATALOG}

# Direct requests still work when a model returns plain text without a tool selection.
PATTERNS = {
    "aid": r"经济(?:压力|困难|负担|紧张)|助学(?:金|贷款)|困难补助|勤工助学|学生资助|(?:学费|生活费|房租|饭钱|家里.{0,3}钱).{0,6}(?:不够|紧张|困难|压力|负担|交不起|付不起)|(?:交不起|凑不齐|付不起|负担不起).{0,4}(?:学费|生活费)|吃不起饭",
    "housing": r"(?:室友|舍友|寝室|宿舍).{0,14}(?:吵|矛盾|闹|冲突|关系不好|关系很差|相处不好|不合|不和|合不来|处不来|冷战|打扰|噪音|打游戏|作息|协调|排挤)|调宿|换(?:寝室|宿舍)|宿管电话",
    "career": r"就业(?:很|有点|好)?(?:迷茫|焦虑|困难|指导)|对.{0,6}就业.{0,4}迷茫|生涯咨询|职业(?:规划|方向|发展|咨询)|找不到工作|不知道.{0,8}(?:做什么工作|找什么工作|毕业.{0,4}干什么)|求职(?:压力|指导)|简历修改",
    "network": r"校园网|网络故障|网络报修|宿舍断网|交我办.{0,6}(?:登不|无法登录)|[jJ][aA]ccount.{0,6}(?:忘记|密码|登不|无法登录)",
    "counseling": r"想找(?:一?个)?人(?:说说话|聊聊|倾诉)|想找.{0,4}心理咨询|心理咨询.{0,6}(?:预约|怎么约|在哪)|预约.{0,4}心理咨询",
    "rights": r"权益(?:受到|被)?(?:侵害|受损|损害|反馈|问题)|维权|校长信箱|投诉|我要申诉|不公平.{0,8}(?:待遇|反映|找谁)|乱收费",
}
DECLINE = re.compile(
    r"只想(?:说|聊|倾诉|吐槽|找人聊)|(?:先|就)听我说|"
    r"(?:别|不要|不想|不用|不需要|暂不|不必|无需).{0,7}(?:建议|推荐|渠道|找人|预约|辅导员|资源|链接|咨询|指导|解决方案)"
)
NEGATED = re.compile(r"(?:不再|不|不是|没有|没|不用|无需)(?:担心|什么|遇到|发生|感到|有|再)?$")
NO_CONFLICT = re.compile(r"(?:没(?:有)?|并无|不存在)(?:任何|什么)?(?:矛盾|冲突|不合)")


def candidates(text):
    hits = []
    for key, pattern in PATTERNS.items():
        for match in re.finditer(pattern, text):
            if not NEGATED.search(text[:match.start()]) and not NO_CONFLICT.search(match.group()):
                hits.append((match.start(), key))
                break
    return [key for _, key in sorted(hits)[:2]]


def model_context(text):
    """Expose only public service descriptions and relevant next steps to the existing model call."""
    hits = candidates(text)
    return {"topics": {k: [item["topic"], item["office"]] for k, item in BY_ID.items()},
            "matches": {key: [BY_ID[key]["office"], BY_ID[key]["first"]] for key in hits}}


def lookup(text, requested):
    if DECLINE.search(text):
        return []
    matches = candidates(text)
    if not matches and any(re.search(pattern, text) for pattern in PATTERNS.values()):
        # Explicitly negated needs should not trigger a speculative alternative.
        return []
    if isinstance(requested, list):
        for key in requested[:2]:
            if (isinstance(key, str) and key in BY_ID and key not in matches
                    and not re.search(PATTERNS[key], text)):
                matches.append(key)
    return matches[:2]
