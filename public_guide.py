"""Reviewed excerpts from SJTU public service guidance, grouped by question."""
import re

SOURCE = {
    "title": "上海交通大学学指委 · 心理中心服务介绍",
    "url": "https://sac.sjtu.edu.cn/index.php?a=show&catid=89&id=2739",
}
SERVICES = {
    "title": "交大青年 · 心理咨询中心服务介绍",
    "url": "https://youth.sjtu.edu.cn/fw_xsbglj/3874.html",
}
GROUP_NOTICE = {
    "title": "上海交通大学心理咨询中心 · 往期团辅招募（已结束）",
    "url": "https://mp.weixin.qq.com/s/8KNVfuDrtZhoR7Q_5VxSMQ",
}
BOOK = "打开「交我办」App，搜索“心理咨询”，进入学校服务页面，按页面提示办理。学校也提供现场前台登记。"
ANSWERS = {
    "booking": BOOK,
    "groups": "在微信搜索公众号「上海交通大学心理咨询中心」，查看最新团辅招募。活动时间、地点和报名方式以当期通知为准。下方链接是往期通知，可在微信里点击文章顶部的公众号名称查找新活动。",
    "general_booking": "通用预约流程是打开「交我办」，搜索“心理咨询”，按学校页面提示办理。",
    "unverified": "现有校方公开资料没有说明你提到的具体条件或校区安排，请向心理中心确认。",
    "support": "适应大学生活、处理与同学的关系、应对学业压力，都是可以带去咨询的话题。你可以从最近的一件事说起。",
    "who": "校团委公开介绍列出的服务对象包括在校全日制本科生、硕士生和博士生。其他身份的办理条件请向中心确认。",
    "live": "具体咨询师、可约时段、余量和你的预约结果，需要在「交我办」的“心理咨询”页面查看。",
    "where": "校方公开介绍中的中心位于学生中心大楼四层 A 区。咨询当天请再核对预约页面上的地点。",
    "hours": "校方公布的中心服务时间为周一至周五 8:30–21:00。这个时间指中心开放时间，个人咨询时段请在「交我办」查看。",
    "rooms": "中心设有个体咨询室，也介绍了正念冥想、睡眠放松和沙盘等功能空间。想了解某项空间的使用安排，可以到前台询问。",
    "unknown": "现有校方公开资料没有说明这个问题。可到「交我办」搜索“心理咨询”查看办理说明，或向心理中心前台确认。",
}
RULES = (
    ("support", r"能聊|聊什么|咨询什么|咨询哪些|哪些问题|适合咨询|压力|学业|适应|人际|室友|感情|情绪|焦虑"),
    ("who", r"谁能|谁可以|哪些人|服务对象|本科生|研究生|博士生|硕士生"),
    ("live", r"余量|名额|有空|有号|排班|时段|还有位|能约到|约上|约满|满了|候补|约到了|我的预约|预约记录|预约结果|预约成功|老师.{0,8}(在吗|在不在|有空)|(?:今天|明天|周[一二三四五六日末]).{0,8}(能约|可约|能去)|代约|帮我约|帮我预约"),
    ("where", r"在哪|哪里|哪儿|地址|地点|怎么走|几楼|哪一层|位置"),
    ("hours", r"几点|开放时间|服务时间|营业|开门|关门|周末|星期六|周六|周日|工作时间"),
    ("rooms", r"功能|空间|冥想|沙盘|放松|提供.{0,6}服务|有哪些服务"),
    ("booking", r"预[约訂]|怎么约|如何约|想约|约个|挂号|登记|入口|交我办|第一次|想.{0,4}咨询|找.{0,5}(老师|人聊)|线下"),
)
UNVERIFIED = re.compile(r"多少钱|费用|收费|免费|保密|隐私|诊断|吃药|取消|改期|改约|证明|留学生|资格|家长|通知.{0,4}(老师|辅导员)|徐汇|张江|临港|七宝")
URGENT = re.compile(r"想死|不想活|活不下去|自杀|轻生|自残|伤害自己|结束生命|已经吞药")

def topics(question):
    if URGENT.search(question):
        return ["urgent"]
    if re.search(r"团辅|团体(?:心理)?辅导|工作坊|心理活动|活动(?:报名|通知|招募)|报名.{0,8}活动", question):
        return ["groups"]
    matches = [name for name, pattern in RULES if re.search(pattern, question)]
    if UNVERIFIED.search(question):
        # Never infer site-specific hours, eligibility or location from general guidance.
        if "booking" in matches and not re.search(r"取消|改期|改约", question):
            return ["general_booking", "unverified"]
        return ["unknown"]
    return matches or ["unknown"]

def answer(keys):
    if "urgent" in keys:
        return {"answer": "如果你现在可能伤害自己或已经受伤，请立即联系当地急救，或请身边可信任的人陪你去最近的急诊。这里无法代为呼救。", "sources": []}
    sources = []
    for key in keys:
        source = {"groups": GROUP_NOTICE, "support": SERVICES, "who": SERVICES}.get(key, SOURCE)
        if source not in sources:
            sources.append(source)
    return {"answer": "\n\n".join(ANSWERS[key] for key in keys), "sources": sources}
