"""Independent service: scheduling, workshops and anonymous feedback.

All mutations use Store.tx (BEGIN IMMEDIATE). User references never leave this module.
Times are canonical Shanghai wall-clock minutes, including on servers set to UTC.
"""
from datetime import datetime, timedelta, timezone
import re
import secrets
import unicodedata
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException

TZ = timezone(timedelta(hours=8))
CAMPUSES = ("闵行", "徐汇", "浦东", "七宝", "其他")
MODES = ("线下", "线上")
SCHEMA = """
CREATE TABLE IF NOT EXISTS care_admin (subject TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS care_teacher (
 id TEXT PRIMARY KEY, subject TEXT UNIQUE, name TEXT, topics TEXT, approach TEXT, campus TEXT, mode TEXT);
CREATE TABLE IF NOT EXISTS care_item (
 id TEXT PRIMARY KEY, teacher TEXT, kind TEXT, title TEXT, start TEXT, end TEXT, campus TEXT,
 mode TEXT, room TEXT, capacity INTEGER, target TEXT, status TEXT, reason TEXT DEFAULT '',
 pre TEXT DEFAULT '', post TEXT DEFAULT '', report TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS care_calendar ON care_item(status,start,end);
CREATE TABLE IF NOT EXISTS care_ticket (
 seq INTEGER PRIMARY KEY, id TEXT UNIQUE, item TEXT, owner TEXT, state TEXT, answer BLOB,
 responded INTEGER DEFAULT 0, reason BLOB DEFAULT '', UNIQUE(item,owner));
CREATE TABLE IF NOT EXISTS care_response (
 item TEXT, score INTEGER, gain BLOB, improve BLOB, answer BLOB, share INTEGER);
CREATE TABLE IF NOT EXISTS care_resource (id TEXT PRIMARY KEY, kind TEXT, title TEXT, content TEXT);
CREATE TABLE IF NOT EXISTS care_note (id TEXT PRIMARY KEY, kind TEXT, content BLOB, state TEXT);
CREATE TABLE IF NOT EXISTS care_hits (page TEXT PRIMARY KEY, n INTEGER)
"""


def install_schema(store):
    with store.tx() as db:
        for sql in SCHEMA.split(";"):
            db.execute(sql)


def uid():
    return secrets.token_hex(8)


def check(ok, message="请核对填写内容。", status=422):
    if not ok:
        raise HTTPException(status, message)


def clean(value, limit=100, optional=False):
    check(isinstance(value, str))
    value = value.strip()
    check((optional or value) and len(value) <= limit and not re.search(r"[\x00-\x08\ud800-\udfff]", value))
    return value


def anonymous(value):
    return re.sub(r"[\w.+-]+@[\w.-]+|\d[\s\d-]{5,}\d|(?:学号|姓名|微信|电话)[：:\s]*[^\s，。；]+",
                  "［已隐藏］", clean(value, 500, True))


def choice(value, options):
    check(isinstance(value, str) and value in options)
    return value


def stamp(value):
    try:
        time = datetime.strptime(clean(value, 16), "%Y-%m-%dT%H:%M")
    except ValueError:
        raise HTTPException(422, "请填写正确的日期和时间。") from None
    check(time.year < 9999, "请核对年份。")
    return time.isoformat(timespec="minutes")


def rows(db, sql, *args):
    return [dict(r) for r in db.execute(sql, args)]


def get(db, table, key):
    row = db.execute(f"SELECT * FROM care_{table} WHERE id=?", (clean(key, 32),)).fetchone()
    check(row, "记录不存在，请刷新。", 404)
    return dict(row)


def role(db, ctx):
    if db.execute("SELECT 1 FROM care_admin WHERE subject=?", (ctx["subject"],)).fetchone():
        return "admin", ""
    row = db.execute("SELECT id FROM care_teacher WHERE subject=?", (ctx["subject"],)).fetchone()
    return ("counselor", row[0]) if row else ("student", "")


def subject_for(db, store, username):
    key = store.mac("member-name", clean(username, 32).lower())
    row = db.execute("SELECT subject FROM member_logins WHERE name_key=?", (key,)).fetchone()
    check(row, "请先注册并核实该账号。")
    return row[0]


def grant(db, store, username, enabled):
    subject = subject_for(db, store, username)
    if enabled:
        check(role(db, {"subject": subject})[0] == "student", "请先核对账号角色。")
        db.execute("INSERT INTO care_admin VALUES(?)", (subject,))
    else:
        db.execute("DELETE FROM care_admin WHERE subject=?", (subject,))
    db.execute("DELETE FROM sessions WHERE account IN (SELECT id FROM accounts WHERE subject=?)", (subject,))
    store.audit(db, subject, "care_admin", "grant" if enabled else "revoke")


def room_key(value):
    return re.sub(r'\s+', '', unicodedata.normalize("NFKC", value)).casefold()


def allocate(db, item, rooms):
    if item["kind"] == "stop":
        return ""
    overlap = rows(db, """SELECT teacher,campus,room,mode FROM care_item
        WHERE status='published' AND start<? AND end>? AND id!=?""",
        item["end"], item["start"], item["target"])
    check(not any(x["teacher"] == item["teacher"] for x in overlap), "咨询师该时段已有排班或活动。", 409)
    if item["mode"] == "线上":
        return "线上"
    used = {room_key(x["room"]) for x in overlap if x["campus"] == item["campus"] and x["mode"] == "线下"}
    available = [item["room"]] if item["room"] else rooms
    room = next((name for name in available if room_key(name) not in used), None)
    check(room, "场地冲突或没有空闲咨询室，请调整时间或地点。", 409)
    return room


def counts(db, item):
    total, attended = db.execute("""SELECT count(*),count(*) FILTER(WHERE state='attended')
        FROM care_ticket WHERE item=?""", (item,)).fetchone()
    valid, average = db.execute("SELECT count(*),round(avg(score),1) FROM care_response WHERE item=?", (item,)).fetchone()
    return dict(total=total, attended=attended, valid=valid, average=average,
                coverage=round(100*valid/attended, 1) if attended else 0)


def promote(db, item):
    db.execute("""UPDATE care_ticket SET state='confirmed' WHERE seq=(
      SELECT min(seq) FROM care_ticket WHERE item=? AND state='waiting')""", (item,))


def forget(db, store, ctx):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='care_item'").fetchone():
        return
    check(role(db, ctx)[0] == "student", "请先由服务管理员解除工作权限。", 409)
    owner = store.mac("care-owner", ctx["subject"])
    for row in db.execute("""SELECT item FROM care_ticket JOIN care_item ON item=care_item.id
        WHERE owner=? AND state='confirmed' AND kind='open' AND start>?""", (owner, now_str(store))):
        promote(db, row[0])
    db.execute("""UPDATE care_ticket SET owner=NULL,answer='',state=CASE
                WHEN state IN ('confirmed','waiting','screening') THEN 'cancelled' ELSE state END WHERE owner=?""", (owner,))


def now_str(store):
    return datetime.fromtimestamp(store.now(), TZ).isoformat(timespec="minutes")[:16]


class Workspace:
    def __init__(self, db, store, ctx, rooms):
        self.db, self.store, self.ctx, self.rooms = db, store, ctx, rooms
        self.role, self.teacher = role(db, ctx)
        self.owner = store.mac("care-owner", ctx["subject"])
        self.guest = ctx["subject"].startswith("guest:")
        self.now = now_str(store)

        self.cipher = AESGCM(bytes.fromhex(store.mac("care-fields-v1", store.issuer)))

    def protect(self, key, field, value):
        if not value:
            return ""
        nonce = secrets.token_bytes(12)
        return nonce + self.cipher.encrypt(nonce, value.encode(), f"{key}/{field}".encode())

    def reveal(self, key, record, *fields):
        for field in fields:
            raw = record.get(field)
            if raw:
                record[field] = self.cipher.decrypt(raw[:12], raw[12:], f"{key}/{field}".encode()).decode()

    def responses(self, key, *, shared=False):
        condition = "AND share=1" if shared else ""
        limit = "LIMIT 40" if shared else ""
        comments = rows(self.db, f"""SELECT gain,improve,answer FROM care_response
            WHERE item=? {condition} ORDER BY random() {limit}""", key)
        for entry in comments:
            self.reveal(key, entry, "gain", "improve", "answer")
        return comments

    def allow(self, ok):
        check(ok, "当前账号没有此操作权限。", 403)

    def item(self, key):
        return get(self.db, "item", key)

    def leads(self, item):
        return self.role == "counselor" and self.teacher == item["teacher"]

    def profile(self, data, remove=False):
        db = self.db
        admin = self.role == "admin"
        key = clean(data.get("id", ""), 32, True)
        self.allow(admin or (self.teacher and key == self.teacher and not remove))
        existing = get(db, "teacher", key) if key else None
        if remove:
            check(existing and not db.execute("""SELECT 1 FROM care_item WHERE teacher=? AND
                (status='pending' OR (status='published' AND (end>? OR (kind!='slot' AND report=''))))""",
                (key, self.now)).fetchone(), "请先处理待审、未结束或未归档日程。", 409)
            db.execute("UPDATE care_teacher SET subject=NULL,name='已离任',topics='',approach='' WHERE id=?", (key,))
            return
        name = clean(data.get("name"), 40) if admin else existing["name"]
        fields = (name, clean(data.get("topics"), 180), clean(data.get("approach"), 180),
                  choice(data.get("campus"), CAMPUSES), choice(data.get("mode"), (*MODES, "线上及线下")))
        if existing:
            check(existing["subject"])
            db.execute("UPDATE care_teacher SET name=?,topics=?,approach=?,campus=?,mode=? WHERE id=?", (*fields, key))
        else:
            sub = subject_for(db, self.store, data.get("username"))
            check(role(db, {"subject": sub})[0] == "student", "该账号已分配角色。", 409)
            db.execute("INSERT INTO care_teacher VALUES(?,?,?,?,?,?,?)", (uid(), sub, *fields))

    def submit(self, data):
        db = self.db
        kind = choice(data.get("kind"), ("slot", "stop", "open", "closed"))
        activity = kind in ("open", "closed")
        self.allow(self.teacher or (activity and self.role == "admin"))
        teacher = self.teacher or clean(data.get("teacher"), 32)
        check(get(db, "teacher", teacher)["subject"])
        target = clean(data.get("target", ""), 32, True)
        check(not (activity and target) and (kind != "stop" or target))
        if target:
            old = self.item(target)
            self.allow(self.leads(old))
            check(old["status"] == "published" and old["kind"] == "slot" and old["start"] > self.now)
            check(not db.execute("SELECT 1 FROM care_item WHERE target=? AND status='pending'", (target,)).fetchone(),
                  "原排班已有待审申请。", 409)
        if kind == "stop":
            start, end, campus, mode = (old[k] for k in ("start", "end", "campus", "mode"))
        else:
            start = stamp(data.get("start"))
            end = stamp(data.get("end")) if activity else (datetime.fromisoformat(start)+timedelta(minutes=50)).isoformat(timespec="minutes")
            campus = choice(data.get("campus"), CAMPUSES)
            mode = choice(data.get("mode"), MODES)
        check(self.now < start < end and start[:10] == end[:10], "请选择未来同一天的有效时段。")
        capacity = data.get("capacity") if activity else 1
        check(type(capacity) is int and 1 <= capacity <= 500)
        title = clean(data.get("title"), 70) if activity else "个体咨询"
        room = clean(data.get("room"), 50) if activity and mode == "线下" else ""
        pre = clean(data.get("pre", ""), 150, True) if activity else ""
        post = clean(data.get("post", ""), 150, True) if activity else ""
        key = uid()
        db.execute("""INSERT INTO care_item(id,teacher,kind,title,start,end,campus,mode,room,capacity,target,status,pre,post)
                      VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)""",
                   (key, teacher, kind, title, start, end, campus, mode, room, capacity, target, pre, post))
        if self.role == "admin":
            self.decide(dict(id=key, approve=True))
        return key

    def decide(self, data):
        self.allow(self.role == "admin")
        db = self.db
        item = self.item(data.get("id"))
        check(item["status"] == "pending", "申请已经处理。", 409)
        if data.get("approve") is False:
            db.execute("UPDATE care_item SET status='rejected',reason=? WHERE id=?",
                       (clean(data.get("reason"), 180), item["id"]))
            return
        check(data.get("approve") is True and item["start"] > self.now, "申请已过期，请驳回后重新提交。")
        if item["target"]:
            old = self.item(item["target"])
            check(old["status"] == "published" and old["start"] > self.now)
            check(not db.execute("SELECT 1 FROM care_ticket WHERE item=? AND state='confirmed'", (old["id"],)).fetchone(),
                  "原时段已有预约，请先联系来访者并处理预约。", 409)
            db.execute("UPDATE care_item SET status='withdrawn' WHERE id=?", (old["id"],))
        room = allocate(db, item, self.rooms)
        db.execute("UPDATE care_item SET room=?,status=? WHERE id=?",
                   (room, "approved" if item["kind"] == "stop" else "published", item["id"]))

    def join(self, data):
        self.allow(not self.guest and self.role == "student")
        item = self.item(data.get("id"))
        db = self.db
        key = item["id"]
        check(item["status"] == "published" and item["start"] > self.now, "报名未开放。", 409)
        # Rejoining creates a new ticket at the back of the queue.
        db.execute("DELETE FROM care_ticket WHERE owner=? AND item=? AND state='cancelled'", (self.owner, key))
        check(not db.execute("SELECT 1 FROM care_ticket WHERE owner=? AND item=?", (self.owner, key)).fetchone(),
              "已提交过，请勿重复预约。", 409)
        occupied = db.execute("SELECT count(*) FROM care_ticket WHERE item=? AND state IN ('confirmed','attended')", (key,)).fetchone()[0]
        full = occupied >= item["capacity"]
        check(item["kind"] != "slot" or not full, "时段已约满。", 409)
        check(not db.execute("""SELECT 1 FROM care_ticket JOIN care_item ON care_item.id=item
            WHERE owner=? AND state IN ('confirmed','waiting','screening') AND start<? AND end>?""",
            (self.owner, item["end"], item["start"])).fetchone(), "与本人预约或报名时间冲突。", 409)
        state = "screening" if item["kind"] == "closed" else "waiting" if full else "confirmed"
        answer = anonymous(data.get("answer", "")) if item["pre"] else ""
        ticket_id = uid()
        db.execute("INSERT INTO care_ticket(id,item,owner,state,answer) VALUES(?,?,?,?,?)",
                   (ticket_id, key, self.owner, state, self.protect(ticket_id, "answer", answer)))

    def handle(self, action, data):
        db = self.db
        ticket = get(db, "ticket", data.get("id"))
        item = self.item(ticket["item"])
        state = ticket["state"]
        reason = ""
        if action == "respond":
            self.allow(ticket["owner"] == self.owner)
            check(state == "attended" and not ticket["responded"] and item["end"] <= self.now and not item["report"],
                  "仅已签到、已结束且未归档的场次可反馈一次。", 409)
            score = data.get("score")
            check(type(score) is int and 1 <= score <= 5)
            gain, improve, answer = [self.protect(item["id"], k, anonymous(data.get(k, "")))
                                     for k in ("gain", "improve", "answer")]
            db.execute("INSERT INTO care_response VALUES(?,?,?,?,?,?)",
                       (item["id"], score, gain, improve, answer, int(data.get("share") is True)))
            db.execute("UPDATE care_ticket SET responded=1 WHERE id=?", (ticket["id"],))
            return
        if action == "cancel":
            own = ticket["owner"] == self.owner
            self.allow(own or self.role == "admin")
            check(state in ("confirmed", "screening", "waiting") and item["start"] > self.now, "当前状态无法取消。", 409)
            reason = "本人取消" if own else clean(data.get("reason"), 140)
            if state == "confirmed" and item["kind"] == "open":
                promote(db, item["id"])
            new = "cancelled"
        else:
            self.allow(self.leads(item))
            if action == "attend":
                check(state == "confirmed" and not item["report"], "当前状态不可核销。", 409)
                if item["kind"] == "slot":
                    check(self.now >= item["end"], "请在咨询结束后标记完成。")
                else:
                    check(self.now[:10] == item["start"][:10], "仅活动当天可签到。")
                new = "attended"
            else:
                check(item["kind"] == "closed" and state == "screening" and self.now < item["start"])
                if action == "accept":
                    n = db.execute("SELECT count(*) FROM care_ticket WHERE item=? AND state IN ('confirmed','attended')",
                                   (item["id"],)).fetchone()[0]
                    check(n < item["capacity"], "名额已满。", 409)
                new = "confirmed" if action == "accept" else "declined"
        db.execute("UPDATE care_ticket SET state=?,reason=? WHERE id=?", (new, self.protect(ticket["id"], "reason", reason), ticket["id"]))

    def execute(self, action, data):
        db = self.db
        admin = self.role == "admin"
        key = data.get("id")
        if action == "view":
            return
        if action == "visit":
            name = choice(data.get("page"), ("visit","home","checkin","assessment","schoolDirectory","groups",
                       "psychoEducation","wellnessRooms","mine","campusHelp","relaxAudio","report","feedback","chat"))
            db.execute("INSERT INTO care_hits VALUES(?,1) ON CONFLICT(page) DO UPDATE SET n=n+1", (name,))
        elif action in ("profile", "remove"):
            self.profile(data, action == "remove")
        elif action == "submit":
            self.submit(data)
        elif action == "week":
            starts = data.get("starts")
            check(isinstance(starts, list) and 1 <= len(starts) <= 28)
            for start in starts:
                self.submit({**data, "kind":"slot", "start":start, "target":""})
        elif action == "decide":
            self.decide(data)
        elif action == "join":
            self.join(data)
        elif action in ("cancel", "attend", "accept", "decline", "respond"):
            self.handle(action, data)
        elif action == "note":
            self.allow(self.role == "student")
            text = anonymous(data.get("content"))
            check(text)
            note_id = uid()
            db.execute("INSERT INTO care_note VALUES(?,?,?,'待处理')",
                       (note_id, choice(data.get("kind"), ("功能建议", "问题反馈")), self.protect(note_id, "content", text)))
        elif action == "resolve":
            self.allow(admin)
            get(db, "note", key)
            db.execute("UPDATE care_note SET state=? WHERE id=?",
                       (choice(data.get("state"), ("待处理","已采纳","已解决")), key))
        elif action in ("resource", "unpublish"):
            self.allow(admin)
            if key:
                get(db, "resource", key)
            if action == "unpublish":
                db.execute("DELETE FROM care_resource WHERE id=?", (key,))
                return
            kind = choice(data.get("kind"), ("文章", "音乐"))
            content = clean(data.get("content"), 4000)
            if kind == "音乐":
                try:
                    url = urlsplit(content)
                    check(url.scheme == "https" and url.hostname and not url.username and "\\" not in content)
                except ValueError:
                    check(False)
            db.execute("INSERT OR REPLACE INTO care_resource VALUES(?,?,?,?)",
                       (key or uid(), kind, clean(data.get("title"), 64), content))
        elif action in ("archive", "post"):
            item = self.item(key)
            self.allow(admin or self.leads(item))
            check(item["status"] == "published" and item["kind"] in ("closed","open")
                  and not item["report"] and self.now >= item["end"], "仅可处理已结束、未归档的活动。", 409)
            if action == "post":
                check(not counts(db, key)["valid"], "已收到反馈，不能再更改问卷。", 409)
                db.execute("UPDATE care_item SET post=? WHERE id=?", (clean(data.get("post"), 150), key))
            else:
                stats = counts(db, key)
                check(data.get("counts") == stats, "统计已变化，请重新生成并核对。", 409)
                fields = [clean(data.get(k), 900) for k in ("gain","pain","next")]
                db.execute("UPDATE care_item SET report=? WHERE id=?", ("\n".join(
                    k+"　"+v for k,v in zip(("核心收获","痛点","改进建议"), fields)), key))
        else:
            check(False, "未知操作。")

    def overview(self):
        totals = {}
        for key, cond in (("consult", "kind='slot'"), ("group", "kind IN ('open','closed')")):
            a, b, c, d = self.db.execute(f"""SELECT count(*),sum(state IN ('confirmed','attended')),
                sum(state='attended'),sum(responded) FROM care_ticket JOIN care_item ON item=care_item.id
                WHERE {cond} AND end<=?""", (self.now,)).fetchone()
            totals[key] = dict(applied=a, confirmed=b or 0, attended=c or 0, valid=d or 0)
        totals["hits"] = dict(self.db.execute("SELECT page,n FROM care_hits"))
        return totals

    def view(self):
        db = self.db
        admin = self.role == "admin"
        teachers = rows(db, """SELECT id,name,topics,approach,campus,mode FROM care_teacher WHERE subject IS NOT NULL ORDER BY name""")
        result = dict(now=self.now, role=self.role, teacher=self.teacher, teachers=teachers,
                      resources=rows(db, "SELECT * FROM care_resource ORDER BY rowid DESC"))
        if admin:
            result.update(notes=rows(db, "SELECT * FROM care_note ORDER BY rowid DESC"), stats=self.overview())
            for note in result["notes"]:
                self.reveal(note["id"], note, "content")
            condition, args = "1", ()
        elif self.teacher:
            condition, args = "teacher=?", (self.teacher,)
        else:
            condition = """(status='published' AND start>?) OR id IN (SELECT item FROM care_ticket WHERE owner=?)"""
            args = (self.now, self.owner)
        items = rows(db, f"SELECT * FROM care_item WHERE {condition} ORDER BY start", *args)
        for item in items:
            key = item["id"]
            seats = db.execute("""SELECT count(*) FROM care_ticket WHERE item=? AND state IN ('confirmed','attended')""",
                               (key,)).fetchone()[0]
            item["left"] = item["capacity"] - seats
            if admin or self.teacher:
                item["counts"] = counts(db, key)
                item["tickets"] = rows(db, "SELECT id,state FROM care_ticket WHERE item=? ORDER BY seq", key)
                if self.teacher and item["pre"]:
                    item["tickets"] = rows(db, """SELECT id,state,answer FROM care_ticket
                        WHERE item=? AND state NOT IN ('cancelled','declined') ORDER BY seq""", key)
                    for ticket in item["tickets"]:
                        self.reveal(ticket["id"], ticket, "answer")
                if item["status"] == "pending":
                    try:
                        item["suggestion"] = allocate(db, item, self.rooms)
                    except HTTPException as e:
                        item["conflict"] = e.detail
                if item["status"] == "published" and item["end"] <= self.now and item["kind"] != "slot":
                    item["responses"] = self.responses(key)
            else:
                item["tickets"] = rows(db, """SELECT id,state,responded,reason FROM care_ticket
                    WHERE item=? AND owner=?""", key, self.owner)
                for ticket in item["tickets"]:
                    self.reveal(ticket["id"], ticket, "reason")
                item["archived"] = bool(item.pop("report"))
                item.pop("target")
                if item["kind"]=="slot" and not item["tickets"]:
                    item["room"] = ""
        result["items"] = items
        return result
