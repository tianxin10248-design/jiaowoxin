"""Campus staff authorization, suspension and health policy.

The caller owns a BEGIN IMMEDIATE transaction and the audit writer. No entry
point reads student records. Subjects are opaque values from the identity
mapper, never names, school IDs, email addresses or raw OIDC claims.
"""
from dataclasses import dataclass
import json
import re
import secrets
import sqlite3

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey


ROLES = ("security", "audit", "ops")
DOMAINS = ("student", "admin")
LOCK_SECONDS = 900
HOUR = 3600
PERIOD = 300


def _require(condition):
    if not condition:
        raise PermissionError("无权执行该操作。")


def _label(value):
    _require(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,96}", value))
    return value


def install(db):
    for statement in (
        """CREATE TABLE IF NOT EXISTS staff_roles(
           subject TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('security','audit','ops')),
           expires INTEGER NOT NULL, withdrawn INTEGER NOT NULL DEFAULT 0,
           failures INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0,
           rebind_after INTEGER NOT NULL DEFAULT 0)""",
        """CREATE TABLE IF NOT EXISTS staff_initial(subject TEXT PRIMARY KEY)""",
        """CREATE TABLE IF NOT EXISTS staff_heads(subject TEXT PRIMARY KEY, expires INTEGER NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS staff_tickets(
           ticket TEXT PRIMARY KEY, kind TEXT NOT NULL, requester TEXT NOT NULL, target TEXT NOT NULL,
           role TEXT, expires INTEGER NOT NULL, valid_until INTEGER NOT NULL,
           approver TEXT, used INTEGER NOT NULL DEFAULT 0)""",
        """CREATE TABLE IF NOT EXISTS staff_blocks(
           subject TEXT, domain TEXT, cause TEXT, PRIMARY KEY(subject,domain,cause))""",
        """CREATE TABLE IF NOT EXISTS staff_events(event_id TEXT PRIMARY KEY, received INTEGER NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS recovery_keys(public BLOB PRIMARY KEY, used INTEGER NOT NULL DEFAULT 0)""",
        """CREATE TABLE IF NOT EXISTS recovery_challenges(
           ticket TEXT PRIMARY KEY, target TEXT NOT NULL, deadline INTEGER NOT NULL,
           nonce TEXT NOT NULL, first_key BLOB, second_key BLOB, used INTEGER NOT NULL DEFAULT 0)""",
    ):
        db.execute(statement)


def bootstrap(db, subjects, now, until):
    """Offline: two distinct school-approved initial security administrators."""
    _require(len(subjects) == 2 and _label(subjects[0]) != _label(subjects[1]))
    original = {r[0] for r in db.execute("SELECT subject FROM staff_initial")}
    if original:
        _require(set(subjects) == original)
        return
    _require(type(until) is int and until > now and not db.execute("SELECT 1 FROM staff_roles").fetchone())
    for subject in subjects:
        db.execute("INSERT INTO staff_initial VALUES(?)", (subject,))
        db.execute("INSERT INTO staff_roles(subject,role,expires) VALUES(?,'security',?)", (subject, until))


def appoint_head(db, subject, until):
    """Offline list of heads authorised to request (never directly grant) roles."""
    _require(type(until) is int and until >= 0)
    db.execute("INSERT OR REPLACE INTO staff_heads VALUES(?,?)", (_label(subject), until))


def is_blocked(db, subject, domain):
    return bool(db.execute(
        "SELECT 1 FROM staff_blocks WHERE subject=? AND domain=? "
        "UNION ALL SELECT 1 FROM accounts WHERE subject=? AND domain=? AND (blocked OR closed) LIMIT 1",
        (subject, domain, subject, domain),
    ).fetchone())


def _revoke_sessions(db, subject, domain):
    db.execute("DELETE FROM sessions WHERE account IN (SELECT id FROM accounts WHERE subject=? AND domain=?)",
               (subject, domain))


def _invalidate_staff(db, subject):
    _revoke_sessions(db, subject, "admin")
    db.execute("UPDATE staff_tickets SET used=1 WHERE requester=? OR target=? OR approver=?",
               (subject, subject, subject))
    db.execute("UPDATE recovery_challenges SET used=1 WHERE target=?", (subject,))


def _active(db, subject, now):
    if is_blocked(db, subject, "admin"):
        return None
    return db.execute("SELECT * FROM staff_roles WHERE subject=? AND expires>? AND withdrawn=0",
                      (subject, now)).fetchone()


def role_for(db, subject, now):
    grant = _active(db, subject, now)
    if not grant or grant["locked_until"] > now or grant["rebind_after"]:
        return ""
    return grant["role"]


def check_admin(db, subject, now, mfa, rebound, *, auth_time=None):
    """Use only verified IdP evidence. Caller commits failure counts on denial.

    On success caller rotates the admin session in this same transaction.
    """
    grant = _active(db, subject, now)
    _require(grant and grant["locked_until"] <= now)
    pending = grant["rebind_after"]
    if mfa is not True or (pending and not (rebound is True and type(auth_time) is int
                                           and pending <= auth_time <= now + 60)):
        failures = grant["failures"] + 1
        locked = failures >= 5
        db.execute("UPDATE staff_roles SET failures=?,locked_until=? WHERE subject=?",
                   (0 if locked else failures, now + LOCK_SECONDS if locked else 0, subject))
        if locked:
            _revoke_sessions(db, subject, "admin")
        _require(False)
    db.execute("UPDATE staff_roles SET failures=0,locked_until=0,rebind_after=0 WHERE subject=?", (subject,))
    return grant["role"], grant["expires"]


def _recover(db, target, now):
    _require(_active(db, target, now))
    _invalidate_staff(db, target)
    db.execute("UPDATE staff_roles SET failures=0,locked_until=0,rebind_after=? WHERE subject=?",
               (int(now), target))


def _block(db, subject, domain, cause, deny):
    _require(domain in (*DOMAINS, "all"))
    for scope in DOMAINS if domain == "all" else (domain,):
        if deny:
            db.execute("INSERT OR IGNORE INTO staff_blocks VALUES(?,?,?)", (subject, scope, cause))
        else:
            db.execute("DELETE FROM staff_blocks WHERE subject=? AND domain=? AND cause=?", (subject, scope, cause))
        # Removing a manual block cannot reverse a confirmed school suspension.
        db.execute("UPDATE accounts SET blocked=EXISTS(SELECT 1 FROM staff_blocks WHERE subject=? AND domain=?) "
                   "WHERE subject=? AND domain=?", (subject, scope, subject, scope))
        if scope == "admin":
            _invalidate_staff(db, subject)
        else:
            _revoke_sessions(db, subject, scope)


def trusted_event(db, subject, domain, event_id, now):
    """Invoke only after authenticating and checking the school's event."""
    _require(domain in (*DOMAINS, "all"))
    _label(subject)
    if not db.execute("INSERT OR IGNORE INTO staff_events VALUES(?,?)", (_label(event_id), now)).rowcount:
        return False
    _block(db, subject, domain, "school", True)
    return True


def _department_head(db, subject, now):
    return db.execute("SELECT 1 FROM staff_heads WHERE subject=? AND expires>?", (subject, now)).fetchone()


def _ticket(db, ticket, kind, now):
    item = db.execute("SELECT * FROM staff_tickets WHERE ticket=? AND kind=? AND valid_until>? AND used=0",
                      (ticket, kind, now)).fetchone()
    _require(item)
    return item


def _apply(db, actor, action, data, now):
    _require(isinstance(data, dict))
    role = role_for(db, actor, now)
    ticket = _label(data.get("ticket"))
    if action in ("request_role", "request_export"):
        if action == "request_role":
            target = _label(data.get("subject"))
            requested, expires = data.get("role"), data.get("until")
            _require(role and _department_head(db, actor, now))
            _require(requested in ROLES and type(expires) is int and now < expires <= 253402300799)
            _require(not _active(db, target, now) and not is_blocked(db, target, "admin"))
        else:
            _require(role == "audit")
            target, requested, expires = actor, "audit", now + LOCK_SECONDS
        db.execute("INSERT INTO staff_tickets(ticket,kind,requester,target,role,expires,valid_until)"
                   " VALUES(?,?,?,?,?,?,?)",
                   (ticket, action, actor, target, requested, expires, min(expires, now + 24 * HOUR)))
        return {"pending": True, "ticket": ticket}

    _require(role == "security")
    if action in ("approve_role", "approve_export"):
        kind = "request_role" if action == "approve_role" else "request_export"
        item = _ticket(db, ticket, kind, now)
        target = item["target"]
        _require(actor not in (target, item["requester"]) and not item["approver"])
        _require(not is_blocked(db, target, "admin"))
        if action == "approve_role":
            _require(_department_head(db, item["requester"], now) and role_for(db, item["requester"], now))
            _require(not _active(db, target, now))
            _invalidate_staff(db, target)
            db.execute("INSERT INTO staff_roles(subject,role,expires) VALUES(?,?,?) "
                       "ON CONFLICT(subject) DO UPDATE SET role=excluded.role,expires=excluded.expires,withdrawn=0",
                       (target, item["role"], item["expires"]))
        else:
            _require(role_for(db, target, now) == "audit")
        db.execute("UPDATE staff_tickets SET approver=?,used=? WHERE ticket=?",
                   (actor, int(action == "approve_role"), ticket))
        return {"approved": True, "ticket": ticket}

    target = _label(data.get("subject"))
    _require(actor != target)
    if action == "recover":
        _require(data.get("verified") is True and _active(db, target, now))
    elif action in ("block", "unblock"):
        _require(data.get("domain") in (*DOMAINS, "all"))
    else:
        _require(action in ("revoke", "offboard") and
                 db.execute("SELECT 1 FROM staff_roles WHERE subject=?", (target,)).fetchone())

    db.execute("INSERT INTO staff_tickets(ticket,kind,requester,target,expires,valid_until,approver,used)"
               " VALUES(?,?,?,?,?,?,?,1)", (ticket, action, actor, target, now, now, actor))
    if action == "recover":
        _recover(db, target, now)
    elif action in ("block", "unblock"):
        _block(db, target, data["domain"], "manual", action == "block")
    else:
        _invalidate_staff(db, target)
        db.execute("UPDATE staff_roles SET withdrawn=1 WHERE subject=?", (target,))
        db.execute("DELETE FROM staff_heads WHERE subject=?", (target,))
        if action == "offboard":
            db.execute("UPDATE accounts SET closed=1 WHERE subject=? AND domain='admin'", (target,))
            _block(db, target, "admin", "offboard", True)
    return {"ok": True, "ticket": ticket}


def act(db, actor, action, data, now):
    """Only principal-scoped operations. No supplied role grants actor privileges."""
    try:
        return _apply(db, actor, action, data, now)
    except sqlite3.IntegrityError:
        raise PermissionError("无权执行该操作。") from None


def consume_export(db, actor, ticket, now):
    item = _ticket(db, _label(ticket), "request_export", now)
    _require(item["requester"] == actor and role_for(db, actor, now) == "audit")
    _require(item["approver"] and role_for(db, item["approver"], now) == "security")
    _require(db.execute("UPDATE staff_tickets SET used=1 WHERE ticket=? AND used=0", (ticket,)).rowcount == 1)
    return True


def register_custodians(db, keys):
    """Offline only. Two separately held Ed25519 keys per emergency, rotate after use."""
    _require(len(keys) == 2 and all(type(k) is bytes and len(k) == 32 for k in keys) and keys[0] != keys[1])
    _require(not db.execute("SELECT 1 FROM recovery_keys WHERE used=0 OR public IN (?,?)", keys).fetchone())
    for key in keys:
        db.execute("INSERT INTO recovery_keys(public) VALUES(?)", (key,))


def emergency_request(db, target, ticket, now, audit):
    """Offline only. Keys are consumed even when this challenge lapses."""
    _label(ticket)
    _require(not db.execute("SELECT 1 FROM recovery_challenges WHERE ticket=?", (ticket,)).fetchone())
    grant = _active(db, _label(target), now)
    _require(grant and grant["role"] == "security")
    keys = [r[0] for r in db.execute("SELECT public FROM recovery_keys WHERE used=0 ORDER BY public")]
    _require(len(keys) == 2)
    _require(not db.execute("SELECT 1 FROM recovery_challenges WHERE used=0 AND deadline>?", (now,)).fetchone())
    # An available security officer must use ordinary recovery. The school
    # custodians still have to verify the actual lockout before signing.
    admins = db.execute("SELECT subject FROM staff_roles WHERE role='security' AND withdrawn=0 AND expires>?",
                        (now,))
    _require(not any(role_for(db, row[0], now) for row in admins))
    db.execute("UPDATE recovery_keys SET used=1")
    deadline = min(int(now) + 600, grant["expires"])
    nonce = secrets.token_urlsafe(32)
    db.execute("INSERT INTO recovery_challenges VALUES(?,?,?,?,?,?,0)", (ticket, target, deadline, nonce, *keys))
    audit("emergency_request", target, ticket)
    return _challenge(ticket, target, deadline, nonce)


def _challenge(ticket, target, deadline, nonce):
    return json.dumps(["jiaowoxin/admin/mfa/recovery/v1", ticket, target, deadline, nonce],
                      separators=(",", ":")).encode("ascii")


def emergency_complete(db, ticket, signatures, now, audit):
    request = db.execute("SELECT * FROM recovery_challenges WHERE ticket=? AND used=0 AND deadline>?",
                         (_label(ticket), now)).fetchone()
    _require(request)
    target = request["target"]
    challenge = _challenge(ticket, target, request["deadline"], request["nonce"])
    _require(isinstance(signatures, dict) and len(signatures) == 2)
    try:
        for key in (request["first_key"], request["second_key"]):
            Ed25519PublicKey.from_public_bytes(key).verify(signatures[key], challenge)
    except (KeyError, ValueError, TypeError, InvalidSignature):
        audit("emergency_denied", target, ticket)
        _require(False)
    grant = _active(db, target, now)
    _require(grant and grant["role"] == "security")
    _require(db.execute("UPDATE recovery_challenges SET used=1 WHERE ticket=? AND used=0", (ticket,)).rowcount)
    _recover(db, target, now)
    audit("emergency_rebind_required", target, ticket)
    return True


@dataclass
class _Probe:
    failures: int = 0
    cycle_start: int = 0
    due: int = 0
    delay: int = 10

    def report(self, healthy, now):
        if healthy:
            self.failures = self.cycle_start = 0
            self.due, self.delay = now + PERIOD, 10
        else:
            if not self.failures or now >= self.cycle_start + PERIOD:
                self.failures += 1
                self.cycle_start, self.delay = now, 10
            self.due = min(now + self.delay, self.cycle_start + PERIOD)
            self.delay = min(self.delay * 2, PERIOD)
        return self.failures


class SyncHealth:
    """Feed actual health checks, never absence of incoming events.

    Serialize report/deadline and persist shortened absolute deadlines on each
    change in the session store. Polling must not count as user activity.
    """
    def __init__(self, *, push=False, query=False):
        self._probes = {name: _Probe() for name, enabled in (("push", push), ("query", query)) if enabled}

    def report(self, source, healthy, now):
        if source not in self._probes or type(healthy) is not bool:
            raise ValueError("未启用该同步方式或健康状态无效。")
        return self._probes[source].report(healthy, now)

    def probes_due(self, now):
        return tuple(name for name, p in self._probes.items() if p.due <= now)

    @property
    def mode(self):
        return next((name for name, p in self._probes.items() if p.failures < 2), "none")

    @property
    def limit(self):
        return (2 if self.mode == "none" else 8) * HOUR

    def deadline(self, started, absolute):
        absolute = min(absolute, started + self.limit)
        warning_at = 0
        if self.mode != "none" and all(p.failures for p in self._probes.values()):
            # If no fallback is healthy, the last first-failure cycle must also finish.
            next_drop = max(p.cycle_start + PERIOD for p in self._probes.values() if p.failures == 1)
            earliest = max(started + 2 * HOUR, next_drop)
            if earliest < absolute:
                warning_at = earliest
        return absolute, warning_at

    def query_due(self, last_check, now):
        return self.mode == "query" and last_check + HOUR <= now
