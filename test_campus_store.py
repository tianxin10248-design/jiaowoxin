"""Synthetic database integration tests for campus login, consent and session boundaries."""
from concurrent.futures import ThreadPoolExecutor
import json
import sqlite3
from tempfile import TemporaryDirectory
import threading
import unittest

from cryptography.exceptions import InvalidTag

from campus import governance
from campus.store import Store, random_id


class CampusStoreTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = tmp.name
        self.now = 1_800_000_000
        self.key = b"isolated-tests-only-" * 2
        self.issuer = "https://fixture.invalid"
        self.store = self.open_store()

    def open_store(self):
        return Store(self.root, self.key, self.issuer, preview=True, clock=lambda: self.now)

    def login(self, sub="synthetic-student", domain="student", *, browser=None, device=None, shared=False,
              mfa=True, eligible=True, until=0, store=None):
        store = store or self.store
        token = random_id()
        flow = dict(domain=domain, browser=browser or random_id(), shared=shared,
                    device=device or random_id(), view="home")
        claims = dict(subject=store.subject(sub), eligible=eligible, until=until, mfa=mfa,
                      rebound=False, auth_time=self.now)
        denial = None
        with store.tx() as db:
            db.execute("INSERT OR IGNORE INTO devices VALUES(?,?,0,?)",
                       (flow["device"], int(shared), self.now + 86400))
            try:
                store.create_session(db, flow, claims, token)
            except PermissionError as error:
                # Failed attempts must persist, including the MFA throttle.
                denial = error
        if denial:
            raise denial
        return store.mac("session", token)

    def session(self, sid, domain="student"):
        with self.store.tx() as db:
            return self.store.session(db, sid, domain)

    def sign(self, sid):
        with self.store.tx() as db:
            account = self.store.session(db, sid, "student")["id"]
            db.execute("UPDATE accounts SET core='core-v1',model='model-v1',withdrawn=0,epoch=epoch+1 WHERE id=?",
                       (account,))
            return self.store.session(db, sid, "student")

    def write(self, sid, revision, data, store=None):
        store = store or self.store
        with store.tx() as db:
            return store.put_records(db, store.session(db, sid, "student"), revision, data)

    def read(self, sid):
        with self.store.tx() as db:
            return self.store.get_records(db, self.store.session(db, sid, "student"))

    def parallel(self, call):
        # Separate store instances share database files but no process-local lock.
        stores = [self.store, self.open_store(), self.open_store(), self.open_store()]
        barrier = threading.Barrier(len(stores), timeout=5)
        def run(pair):
            index, store = pair
            barrier.wait()
            return call(index, store)
        with ThreadPoolExecutor(max_workers=len(stores)) as pool:
            return list(pool.map(run, enumerate(stores)))

    def test_lt04_one_use_scope_expiry_and_concurrent_ticket_consumption(self):
        with self.store.tx() as db:
            token = self.store.issue(db, "login", {"opaque": "state-reference"})
            short = self.store.issue(db, "logout", {}, seconds=5)
            self.assertNotEqual(db.execute("SELECT id FROM flow LIMIT 1").fetchone()[0], token)
        self.assertIsNone(self.store.consume("logout", token))
        self.assertIsNone(self.store.consume("login", "invalid"))
        results = self.parallel(lambda _, s: s.consume("login", token))
        self.assertEqual(results.count({"opaque": "state-reference"}), 1)
        self.assertEqual(results.count(None), 3)
        self.now += 5
        self.assertIsNone(self.store.consume("logout", short))
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM flow").fetchone()[0], 0)

    def test_lt06_concurrent_first_login_one_account_independent_student_sessions(self):
        sessions = self.parallel(lambda _, s: self.login(store=s))
        self.assertEqual(len(set(sessions)), 4)
        self.assertEqual(len({self.session(s)["id"] for s in sessions}), 1)
        self.sign(sessions[0])
        self.assertTrue(self.session(sessions[3])["core"])
        outcomes = self.parallel(lambda i, s: self.write(sessions[i], 0, {"sample": i}, store=s))
        self.assertEqual(outcomes.count(True), 1)
        self.assertEqual(self.read(sessions[1]), {"revision": 1, "data": {"sample": outcomes.index(True)}})
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM accounts").fetchone()[0], 1)

    def test_lt06_no_account_for_invalid_eligibility_or_unapproved_staff(self):
        for kwargs in ({"until": self.now}, {"eligible": False}, {"domain": "admin"}):
            with self.assertRaises(PermissionError):
                self.login(**kwargs)
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM accounts").fetchone()[0], 0)
        sids = [self.login("ops"), self.login("ops")]
        staff = self.login("ops", "admin")
        with self.assertRaises(PermissionError):
            self.login("ops", eligible=False)
        self.assertTrue(all(self.session(sid) is None for sid in sids))
        self.assertEqual(self.session(staff, "admin")["role"], "ops")

    def test_lt07_concurrent_staff_logins_leave_one_session_and_failures_survive_requests(self):
        sids = self.parallel(lambda _, s: self.login("ops", "admin", store=s))
        self.assertEqual(sum(bool(self.session(sid, "admin")) for sid in sids), 1)
        student = self.login("ops")
        for _ in range(5):
            with self.assertRaises(PermissionError):
                self.login("ops", "admin", mfa=False)
        self.assertFalse(any(self.session(sid, "admin") for sid in sids))
        self.now += 899
        with self.assertRaises(PermissionError):
            self.login("ops", "admin")
        self.now += 1
        self.assertIsNotNone(self.session(self.login("ops", "admin"), "admin"))
        self.assertIsNotNone(self.session(student))

    def test_lt23_same_subject_separate_domains_and_offboarding(self):
        student = self.login("ops")
        self.sign(student)
        self.assertTrue(self.write(student, 0, {"mark": "only-student"}))
        staff = self.login("ops", "admin")
        self.assertIsNone(self.session(staff, "student"))
        self.assertIsNone(self.session(student, "admin"))
        self.assertNotEqual(self.session(student)["id"], self.session(staff, "admin")["id"])
        self.assertEqual(self.session(student)["role"], "")
        with self.store.tx() as db:
            governance.act(db, self.store.subject("security-b"), "offboard",
                           {"subject": self.store.subject("ops"), "ticket": "STAFF-ONLY"}, self.now)
        self.assertIsNone(self.session(staff, "admin"))
        self.assertEqual(self.read(student)["data"], {"mark": "only-student"})
        with self.assertRaises(PermissionError):
            self.login("ops", "admin")
        with self.store.tx() as db:
            governance.trusted_event(db, self.store.subject("ops"), "all", "school-disabled", self.now)
        self.assertIsNone(self.session(student))
        with self.assertRaises(PermissionError):
            self.login("ops")

    def test_lt01_same_browser_switch_drops_previous_student_session(self):
        first = self.login("user-one", browser="student-browser")
        self.sign(first)
        self.write(first, 0, {"only": "first"})
        second = self.login("user-two", browser="student-browser")
        self.assertIsNone(self.session(first))
        self.assertFalse(self.session(second)["core"])
        self.sign(second)
        self.assertEqual(self.read(second), {"data": {}, "revision": 0})
        self.assertEqual(self.read(self.login("user-one"))["data"], {"only": "first"})

    def test_lt23_same_browser_across_domains_only_replaces_session_in_its_own_domain(self):
        browser = "one-device"
        student = self.login("ops", browser=browser)
        admin = self.login("ops", "admin", browser=browser)
        self.assertIsNotNone(self.session(student))
        second = self.login("different-student", browser=browser)
        self.assertIsNone(self.session(student))
        self.assertIsNotNone(self.session(admin, "admin"))
        new_admin = self.login("audit", "admin", browser=browser)
        self.assertIsNone(self.session(admin, "admin"))
        self.assertEqual(self.session(new_admin, "admin")["role"], "audit")
        self.assertIsNotNone(self.session(second))

    def test_lt19_vault_rejects_unsigned_admin_and_stale_contexts_across_reconsent(self):
        sid = self.login()
        staff = self.session(self.login("ops", "admin"), "admin")

        def assert_denied(ctx):
            with self.store.tx() as db:
                with self.assertRaises(PermissionError):
                    self.store.get_records(db, ctx)
                with self.assertRaises(PermissionError):
                    self.store.put_records(db, ctx, 0, {"mark": "unauthorized"})

        assert_denied(self.session(sid))
        assert_denied(staff)
        old = self.sign(sid)
        self.write(sid, 0, {"mark": "withdrawn"})
        with self.store.tx() as db:
            self.store.withdraw(db, old)
        assert_denied(old)
        fresh = self.sign(sid)
        assert_denied(old)
        self.write(sid, 0, {"mark": "fresh"})
        with self.store.tx() as db:
            self.store.withdraw(db, old, closing=True)
            self.store.withdraw(db, staff, closing=True)
            self.assertEqual(db.execute("SELECT count(*) FROM jobs").fetchone()[0], 1)
        self.assertEqual(self.session(sid)["generation"], fresh["generation"])
        self.assertEqual(self.read(sid)["data"], {"mark": "fresh"})
        self.assertIsNotNone(self.session(staff["sid"], "admin"))

    def test_lt22_idle_absolute_polling_and_expired_device_markers(self):
        personal = self.login(device="personal")
        shared = self.login(shared=True, device="shared")
        admin = self.login("audit", "admin")
        deadline = self.login("short", until=self.now + 600)
        self.assertEqual(self.session(personal)["absolute"], self.now + 7200)
        self.assertEqual(self.session(personal)["idle"], self.now + 1800)
        self.assertEqual(self.session(admin, "admin")["idle"], self.now + 900)
        self.assertEqual(self.session(deadline)["absolute"], self.now + 600)
        self.now += 600
        self.assertIsNone(self.session(deadline))
        self.assertEqual(self.session(shared)["idle"], self.now + 300)
        self.now += 300
        self.assertIsNone(self.session(shared))
        self.assertIsNone(self.session(admin, "admin"))
        self.assertIsNotNone(self.session(personal))
        self.now += 900
        self.store.sweep()
        self.assertIsNone(self.session(personal))
        with self.store.tx() as db:
            rows = db.execute("SELECT id,pending FROM devices WHERE id IN ('personal','shared')")
            self.assertEqual(dict(rows), {"personal": 1, "shared": 1})
            self.assertEqual(db.execute("SELECT shared FROM devices WHERE id='shared'").fetchone()[0], 1)

    def test_lt25_transient_recovery_then_durable_shorter_absolute_deadline(self):
        health = self.store.health = governance.SyncHealth(query=True)
        started = self.now
        sid = self.login()
        self.assertEqual(self.session(sid)["absolute"], started + 28800)
        self.now += 300
        health.report("query", False, self.now)
        self.assertEqual(self.session(sid)["warning"], started + 7200)
        health.report("query", True, self.now + 10)
        self.assertFalse(self.session(sid)["warning"])
        self.now += 300
        health.report("query", False, self.now)
        self.now += 300
        health.report("query", False, self.now)
        self.assertEqual(self.session(sid)["absolute"], started + 7200)
        health.report("query", True, self.now + 10)
        self.assertEqual(self.session(sid)["absolute"], started + 7200)
        self.assertEqual(self.session(sid)["idle"], started + 1800)

    def test_lt10_rate_counters_atomic_per_actor_and_per_purpose(self):
        permitted = self.parallel(lambda _, s: s.rate("auth", "actor-a", 2))
        self.assertEqual(permitted.count(True), 2)
        self.assertTrue(self.store.rate("chat", "actor-a", 2))
        self.assertTrue(self.store.rate("auth", "actor-b", 2))
        self.now += 60
        self.store.sweep()
        self.assertTrue(self.store.rate("auth", "actor-a", 2))
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM rate").fetchone()[0], 1)

    def test_lt05_audit_is_pseudonymous_and_immutable(self):
        with self.store.tx() as db:
            self.store.audit(db, "private-subject", "not an event name", "ok", "private-ticket")
            self.store.audit(db, "private-subject", "desk", "denied", "private-ticket")
            entries = self.store.log(db)
            self.assertEqual([e["event"] for e in entries], ["desk", "denied"])
            self.assertNotIn("private-", json.dumps(entries))
            self.assertEqual(entries[0]["actor"], entries[1]["actor"])
            self.assertNotEqual(entries[0]["trace"], entries[1]["trace"])
            for statement in ("DELETE FROM events", "UPDATE events SET result='mutated'"):
                with self.assertRaises(sqlite3.IntegrityError):
                    db.execute(statement)
            self.assertEqual(self.store.log(db), entries)
        with self.assertRaises(RuntimeError):
            with self.store.tx() as db:
                db.execute("INSERT INTO events(time,actor,event,result,trace,ticket,seal) "
                           "VALUES(1,'fixture','synthetic','ok','trace','','not-a-valid-seal')")
                self.store.log(db)
        with self.store.tx() as db:
            self.assertEqual(self.store.log(db), entries)

    def test_lt08_ciphertext_bound_to_owner_and_key_binding(self):
        first, second = self.login("unit-a"), self.login("unit-b")
        a, b = self.sign(first), self.sign(second)
        self.write(first, 0, {"example": "sample-never-in-identity-store"})
        self.write(second, 0, {"example": "second-vault"})
        for path in (self.store.path, self.store.vault):
            payload = path.read_bytes()
            self.assertNotIn(b"sample-never-in-identity-store", payload)
            self.assertNotIn(b"unit-a", payload)
        with self.assertRaises(InvalidTag):
            with self.store.tx() as db:
                db.execute("UPDATE vault.personal SET content=(SELECT content FROM vault.personal WHERE owner=?) "
                           "WHERE owner=?", (a["id"], b["id"]))
                self.store.get_records(db, b)
        self.assertEqual(self.read(second)["data"]["example"], "second-vault")
        with self.assertRaises(RuntimeError):
            Store(self.root, b"Z" * 32, self.issuer)
        with self.assertRaises(RuntimeError):
            Store(self.root, self.key, "https://different.invalid")
        self.assertTrue(self.open_store().path.exists())

    def test_lt19_reconsent_does_not_cancel_held_deletion_or_delete_new_generation(self):
        sid, other = self.login(), self.login()
        signed = self.sign(sid)
        self.write(other, 0, {"saved": "old-generation"})
        with self.store.tx() as db:
            self.store.withdraw(db, self.store.session(db, sid, "student"))
            self.store.withdraw(db, self.store.session(db, other, "student"))
            self.assertEqual(db.execute("SELECT count(*) FROM jobs").fetchone()[0], 1)
            db.execute("UPDATE jobs SET hold_until=?,reason='synthetic-hold',review=1", (self.now + 60,))
        self.assertEqual(self.session(other)["generation"], signed["generation"] + 1)
        self.assertFalse(self.session(other)["model"])
        fresh = self.login()
        self.assertTrue(self.session(fresh)["withdrawn"])
        self.assertFalse(self.session(fresh)["core"])
        self.sign(fresh)
        self.assertEqual(self.read(fresh), {"revision": 0, "data": {}})
        self.write(fresh, 0, {"saved": "new-generation"})
        self.store.sweep()
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM vault.personal").fetchone()[0], 2)
            self.assertEqual(db.execute("SELECT reason FROM jobs").fetchone()[0], "synthetic-hold")
        self.now += 60
        self.store.sweep()
        self.assertEqual(self.read(fresh)["data"], {"saved": "new-generation"})
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM vault.personal").fetchone()[0], 1)
            self.assertEqual(tuple(db.execute("SELECT status, reason FROM jobs").fetchone()), ("done", ""))

    def test_lt19_retry_after_temporary_deletion_failure_and_close_only_student(self):
        staff = self.login("audit", "admin")
        student = self.login("audit")
        self.sign(student)
        self.write(student, 0, {"sample": 1})
        with self.store.tx() as db:
            self.store.withdraw(db, self.store.session(db, student, "student"), closing=True)
            db.execute("CREATE TRIGGER vault.synthetic_hold BEFORE DELETE ON personal "
                       "BEGIN SELECT RAISE(ABORT,'temporary'); END")
        self.assertIsNone(self.session(student))
        self.assertIsNotNone(self.session(staff, "admin"))
        with self.assertRaises(PermissionError):
            self.login("audit")
        self.store.sweep()
        with self.store.tx() as db:
            row = db.execute("SELECT status,retry FROM jobs").fetchone()
            self.assertEqual(tuple(row), ("failed", self.now + 60))
            db.execute("DROP TRIGGER vault.synthetic_hold")
        self.now += 59
        self.store.sweep()
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM vault.personal").fetchone()[0], 1)
        self.now += 1
        self.store.sweep()
        with self.store.tx() as db:
            self.assertEqual(db.execute("SELECT status FROM jobs").fetchone()[0], "done")
            self.assertEqual(db.execute("SELECT count(*) FROM vault.personal").fetchone()[0], 0)
            self.assertEqual([e["result"] for e in self.store.log(db) if e["event"] == "cleanup"],
                             ["ok", "retry"])
