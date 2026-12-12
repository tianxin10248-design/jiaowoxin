"""Campus account state. No browser identifiers or SSO tokens in the student vault."""
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from . import governance


def random_id():
    return secrets.token_urlsafe(32)


def packed(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


class Store:
    def __init__(self, root, secret, issuer, *, preview=False, clock=time.time):
        if len(secret) < 32:
            raise ValueError("请提供独立的服务端密钥")
        self.secret, self.issuer, self.preview = secret, issuer, preview
        self.health = governance.SyncHealth()
        self.clock = clock
        self.lock = threading.RLock()
        root = Path(root)
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not preview and root.stat().st_mode & 0o077:
            raise RuntimeError("多人版数据目录需仅对服务账号开放。")
        self.path = root / "identity.sqlite3"
        self.vault = root / "records.sqlite3"
        with self.tx() as db:
            for statement in SCHEMA:
                db.execute(statement)
            governance.install(db)
            fingerprint = self.mac("store", issuer)
            db.execute("INSERT OR IGNORE INTO config VALUES('binding',?)", (fingerprint,))
            if db.execute("SELECT value FROM config WHERE name='binding'").fetchone()[0] != fingerprint:
                raise RuntimeError("密钥或签发方变更，请先核实身份映射。")
            if preview:
                self.seed(db)

    def now(self):
        return int(self.clock())

    def mac(self, purpose, value):
        return hmac.new(self.secret, packed([purpose, value]).encode(), hashlib.sha256).hexdigest()

    def subject(self, sub):
        return self.mac("identity", [self.issuer, sub])

    def seed(self, db):
        until = self.now() + 86400 * 30
        ids = [self.subject(n) for n in ("security-a", "security-b")]
        governance.bootstrap(db, ids, self.now(), until)
        governance.appoint_head(db, ids[0], until)
        for role in ("ops", "audit"):
            db.execute("INSERT OR IGNORE INTO staff_roles(subject,role,expires) VALUES(?,?,?)",
                       (self.subject(role), role, until))

    @contextmanager
    def tx(self):
        # BEGIN IMMEDIATE serializes ticket consumption, write revision checks and revocation.
        with self.lock:
            db = sqlite3.connect(self.path, timeout=5)
            db.row_factory = sqlite3.Row
            try:
                db.execute("ATTACH DATABASE ? AS vault", (str(self.vault),))
                db.execute("PRAGMA secure_delete=ON")
                db.execute("BEGIN IMMEDIATE")
                yield db
                db.commit()
            finally:
                db.close()

    def audit(self, db, actor, event, result, ticket=""):
        head = db.execute("SELECT seal FROM events ORDER BY seq DESC LIMIT 1").fetchone()
        # Only allow internal event names and opaque reference codes.
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", event):
            event = "denied"
        fields = [self.now(), self.mac("audit", actor)[:20], event, result, secrets.token_hex(10),
                  self.mac("ticket", ticket)[:16] if ticket else ""]
        seal = self.mac("chain", [(head[0] if head else ""), fields])
        db.execute("INSERT INTO events(time,actor,event,result,trace,ticket,seal) VALUES(?,?,?,?,?,?,?)",
                   (*fields, seal))

    def log(self, db):
        prev, events = "", []
        for row in db.execute("SELECT time,actor,event,result,trace,ticket,seal FROM events ORDER BY seq"):
            fields = list(row)[:-1]
            if not hmac.compare_digest(self.mac("chain", [prev, fields]), row["seal"]):
                raise RuntimeError("审计完整性异常")
            prev = row["seal"]
            events.append({k: row[k] for k in row.keys() if k != "seal"})
        return events[::-1]

    def issue(self, db, kind, data, seconds=120):
        ticket = random_id()
        db.execute("INSERT INTO flow VALUES(?,?,?,?)",
                   (self.mac("ticket-id", ticket), kind, self.now() + seconds, packed(data)))
        return ticket

    def consume(self, kind, ticket):
        if not isinstance(ticket, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", ticket):
            return None
        with self.tx() as db:
            row = db.execute("DELETE FROM flow WHERE id=? AND kind=? RETURNING expires,payload",
                             (self.mac("ticket-id", ticket), kind)).fetchone()
        return json.loads(row["payload"]) if row and row["expires"] > self.now() else None

    def rate(self, bucket, key, limit, seconds=60):
        with self.tx() as db:
            now = self.now()
            key = self.mac(bucket, [key, now // seconds])
            db.execute("INSERT INTO rate VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET n=n+1",
                       (key, now + seconds))
            return db.execute("SELECT n FROM rate WHERE id=?", (key,)).fetchone()[0] <= limit

    def session(self, db, sid, domain):
        row = db.execute("""SELECT a.*,s.id sid,s.browser,s.device,s.started,s.idle,s.absolute,s.shared,s.view
                         FROM sessions s JOIN accounts a ON a.id=s.account
                         WHERE s.id=? AND a.domain=?""", (sid, domain)).fetchone()
        if not row:
            return None
        ctx = dict(row)
        now = self.now()
        absolute, warning = self.health.deadline(ctx["started"], ctx["absolute"])
        if absolute < ctx["absolute"]:
            db.execute("UPDATE sessions SET absolute=? WHERE id=?", (absolute, sid))
        role = governance.role_for(db, row["subject"], now) if domain == "admin" else ""
        if (now >= min(absolute, row["idle"]) or row["blocked"] or row["closed"]
                or (domain == "admin" and not role)):
            db.execute("DELETE FROM sessions WHERE id=?", (sid,))
            return None
        ctx.update(role=role, absolute=absolute, warning=warning)
        return ctx

    def create_session(self, db, flow, claims, token):
        domain, subject = flow["domain"], claims["subject"]
        now = self.now()
        until = claims["until"] or 253402300799
        if (not claims["eligible"] or until <= now or governance.is_blocked(db, subject, domain)):
            if not claims["eligible"] or until <= now:
                db.execute("DELETE FROM sessions WHERE account IN (SELECT id FROM accounts WHERE domain=? AND subject=?)",
                           (domain, subject))
            raise PermissionError
        if domain == "admin":
            _, expires = governance.check_admin(db, subject, now, claims["mfa"],
                                                 claims["rebound"], auth_time=claims["auth_time"])
            until = min(expires, until)
        db.execute("""INSERT INTO accounts(id,subject,domain,checked) VALUES(?,?,?,?)
                    ON CONFLICT(domain,subject) DO UPDATE SET checked=excluded.checked,uncertain=0""",
                   (random_id(), subject, domain, now))
        account = db.execute("SELECT id FROM accounts WHERE domain=? AND subject=?",
                             (domain, subject)).fetchone()[0]
        if domain == "admin":
            db.execute("DELETE FROM sessions WHERE account=?", (account,))
        db.execute("DELETE FROM sessions WHERE browser=? AND account IN (SELECT id FROM accounts WHERE domain=?)",
                   (flow["browser"], domain))
        shared = int(flow["shared"])
        db.execute("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?)",
                   (self.mac("session", token), account, flow["browser"], flow["device"], now,
                    now + (900 if shared or domain == "admin" else 1800),
                    min(now + self.health.limit, until), shared, flow["view"]))
        self.audit(db, account, "login_" + domain, "ok")

    def require_owner(self, db, ctx):
        if not db.execute("""SELECT id FROM accounts WHERE id=? AND domain='student'
                            AND generation=? AND core!='' AND NOT blocked AND NOT closed""",
                          (ctx["id"], ctx["generation"])).fetchone():
            raise PermissionError

    def revision(self, db, ctx):
        self.require_owner(db, ctx)
        row = db.execute("SELECT revision FROM vault.personal WHERE owner=? AND generation=?",
                         (ctx["id"], ctx["generation"])).fetchone()
        return row[0] if row else 0

    def get_records(self, db, ctx):
        self.require_owner(db, ctx)
        row = db.execute("SELECT * FROM vault.personal WHERE owner=? AND generation=?",
                         (ctx["id"], ctx["generation"])).fetchone()
        if not row:
            return {"revision": 0, "data": {}}
        binding = [ctx["id"], ctx["generation"], row["revision"]]
        key = bytes.fromhex(self.mac("archive", binding[:2]))
        raw = AESGCM(key).decrypt(row["content"][:12], row["content"][12:], packed(binding).encode())
        return {"revision": row["revision"], "data": json.loads(raw)}

    def put_records(self, db, ctx, revision, data):
        if self.revision(db, ctx) != revision:
            return False
        owner = ctx["id"], ctx["generation"]
        nonce = os.urandom(12)
        key = bytes.fromhex(self.mac("archive", list(owner)))
        binding = packed([*owner, revision + 1]).encode()
        content = nonce + AESGCM(key).encrypt(nonce, packed(data).encode(), binding)
        db.execute("INSERT OR REPLACE INTO vault.personal VALUES(?,?,?,?)", (*owner, revision + 1, content))
        return True

    def withdraw(self, db, ctx, closing=False):
        account = ctx["id"]
        current = db.execute("SELECT core,model FROM accounts WHERE id=? AND generation=? AND domain='student' AND NOT closed",
                             (account, ctx["generation"])).fetchone()
        if not current:
            return
        if current["core"]:
            db.execute("INSERT OR IGNORE INTO jobs(owner,generation,created) VALUES(?,?,?)",
                       (account, ctx["generation"], self.now()))
            db.execute("""UPDATE accounts SET core='',model='',withdrawn=1,generation=generation+1,
                       epoch=epoch+1 WHERE id=?""", (account,))
            for purpose in ("core", "model"):
                db.execute("INSERT INTO consent VALUES(?,?,?,?,?)",
                           (account, purpose, current[purpose], 0, self.now()))
        if closing:
            db.execute("UPDATE accounts SET closed=1 WHERE id=?", (account,))
            db.execute("DELETE FROM sessions WHERE account=?", (account,))
        self.audit(db, account, "close" if closing else "withdraw", "ok")

    def sweep(self):
        now = self.now()
        with self.tx() as db:
            db.execute("DELETE FROM flow WHERE expires<=?", (now,))
            db.execute("DELETE FROM rate WHERE expires<=?", (now,))
            db.execute("DELETE FROM attempts WHERE expires<=?", (now,))
            db.execute("DELETE FROM sessions WHERE min(idle,absolute)<=?", (now,))
            db.execute("DELETE FROM devices WHERE expires<=?", (now,))
            rows = db.execute("""SELECT owner,generation FROM jobs
                              WHERE status!='done' AND retry<=? AND hold_until<=? LIMIT 30""", (now, now)).fetchall()
            for owner, generation in rows:
                try:
                    db.execute("DELETE FROM vault.personal WHERE owner=? AND generation=?", (owner, generation))
                    db.execute("UPDATE jobs SET status='done',reason='',review=0,hold_until=0 WHERE owner=? AND generation=?", (owner, generation))
                    self.audit(db, owner, "cleanup", "ok")
                except sqlite3.Error:
                    db.execute("UPDATE jobs SET status='failed',retry=? WHERE owner=? AND generation=?",
                               (now + 60, owner, generation))
                    self.audit(db, owner, "cleanup", "retry")
                    print("校园档案清理失败，已安排自动重试。请检查受限审计队列。", flush=True)


SCHEMA = (
    "CREATE TABLE IF NOT EXISTS config(name TEXT PRIMARY KEY,value TEXT)",
    """CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,subject TEXT,domain TEXT,
       blocked INT DEFAULT 0,closed INT DEFAULT 0,checked INTEGER DEFAULT 0,uncertain INT DEFAULT 0,
       core TEXT DEFAULT '',model TEXT DEFAULT '',withdrawn INT DEFAULT 0,generation INT DEFAULT 1,epoch INT DEFAULT 1,
       UNIQUE(domain,subject))""",
    "CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,account TEXT,browser TEXT,device TEXT,started INT,idle INT,absolute INT,shared INT,view TEXT)",
    "CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,shared INT,pending INT,expires INT)",
    "CREATE TABLE IF NOT EXISTS attempts(browser TEXT PRIMARY KEY,nonce TEXT,expires INT)",
    "CREATE TABLE IF NOT EXISTS exits(device TEXT PRIMARY KEY,browser TEXT,domain TEXT,nonce TEXT)",
    """CREATE TRIGGER IF NOT EXISTS recheck AFTER DELETE ON sessions BEGIN
        UPDATE devices SET pending=1 WHERE id=OLD.device;
        INSERT OR REPLACE INTO exits VALUES(OLD.device,OLD.browser,
            (SELECT domain FROM accounts WHERE id=OLD.account),lower(hex(randomblob(24))));
        DELETE FROM attempts WHERE browser=OLD.browser;
       END""",
    """CREATE TRIGGER IF NOT EXISTS forget_device AFTER DELETE ON devices BEGIN
        DELETE FROM exits WHERE device=OLD.id;
       END""",
    "CREATE TABLE IF NOT EXISTS flow(id TEXT PRIMARY KEY,kind TEXT,expires INT,payload TEXT)",
    "CREATE TABLE IF NOT EXISTS rate(id TEXT PRIMARY KEY,n INT,expires INT)",
    "CREATE TABLE IF NOT EXISTS consent(account TEXT,purpose TEXT,version TEXT,accepted INT,time INT)",
    """CREATE TABLE IF NOT EXISTS jobs(owner TEXT,generation INT,created INT,status TEXT DEFAULT 'pending',
       retry INT DEFAULT 0,reason TEXT DEFAULT '',hold_until INT DEFAULT 0,review INT DEFAULT 0,PRIMARY KEY(owner,generation))""",
    "CREATE TABLE IF NOT EXISTS vault.personal(owner TEXT,generation INT,revision INT,content BLOB,PRIMARY KEY(owner,generation))",
    "CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,time INT,actor TEXT,event TEXT,result TEXT,trace TEXT,ticket TEXT,seal TEXT)",
    "CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'append only'); END",
    "CREATE TRIGGER IF NOT EXISTS no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'append only'); END",
)
