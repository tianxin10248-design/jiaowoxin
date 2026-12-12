"""P0 campus governance. Synthetic IDs only and an isolated in-memory database."""
import sqlite3
import unittest

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from campus import governance as g


class GovernanceTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.execute("CREATE TABLE accounts(id TEXT PRIMARY KEY,domain TEXT,subject TEXT,"
                        "blocked INTEGER DEFAULT 0,closed INTEGER DEFAULT 0)")
        self.db.execute("CREATE TABLE sessions(account TEXT)")
        g.install(self.db)
        g.bootstrap(self.db, ["first", "second"], 1000, 10000)
        g.appoint_head(self.db, "first", until=9000)
        for scope in g.DOMAINS:
            self.db.execute("INSERT INTO accounts(id,domain,subject) VALUES(?,?,'first')", (scope, scope))
            self.db.execute("INSERT INTO sessions VALUES(?)", (scope,))

    def request(self, actor="first", subject="editor", role="ops", ticket="role1", until=2100):
        return g.act(self.db, actor, "request_role",
                     dict(ticket=ticket, subject=subject, role=role, until=until), 1030)

    def grant(self, subject="editor", role="ops", ticket="role1"):
        self.request(subject=subject, role=role, ticket=ticket)
        g.act(self.db, "second", "approve_role", {"ticket": ticket}, 1035)

    def sessions(self):
        return [r[0] for r in self.db.execute("SELECT account FROM sessions")]

    def test_two_distinct_initial_admins_no_bootstrap_renewal(self):
        with self.assertRaises(PermissionError):
            g.bootstrap(self.db, ["first", "first"], 1001, 20000)
        with self.assertRaises(PermissionError):
            g.bootstrap(self.db, ["first", "third"], 1001, 20000)
        g.bootstrap(self.db, ["first", "second"], 1001, 20000)
        self.assertEqual(g.role_for(self.db, "first", 10000), "")

    def test_lt03_conflict_self_approval_expiration_and_offboarding(self):
        denied = self.assertRaises
        with denied(PermissionError):
            self.request(actor="second")
        self.request()
        with denied(PermissionError):
            g.act(self.db, "first", "approve_role", {"ticket": "role1"}, 1035)
        g.act(self.db, "second", "approve_role", {"ticket": "role1"}, 1035)
        with denied(PermissionError):
            self.request(role="audit", ticket="other")
        self.assertEqual(g.role_for(self.db, "editor", 2099), "ops")
        self.assertEqual(g.role_for(self.db, "editor", 2100), "")
        self.db.execute("INSERT INTO accounts(id,domain,subject) VALUES('staff','admin','editor')")
        self.db.execute("INSERT INTO sessions VALUES('staff')")
        for actor in ("first", "editor"):
            with denied(PermissionError):
                g.act(self.db, actor, "delete_audit", {"ticket": "X"}, 1040)
        g.act(self.db, "first", "revoke", {"subject": "editor", "ticket": "revoke1"}, 1040)
        self.assertNotIn("staff", self.sessions())
        self.assertEqual(g.role_for(self.db, "editor", 1041), "")
        self.grant(ticket="other")
        g.act(self.db, "first", "offboard", {"subject": "editor", "ticket": "left"}, 1050)
        with denied(PermissionError):
            self.request(role="audit", ticket="prohibited")

    def test_lt07_mfa_required_and_five_failures_lock_for_exactly_fifteen_minutes(self):
        db = self.db
        for t in range(1010, 1015):
            with self.assertRaises(PermissionError):
                g.check_admin(db, "first", t, False, False)
        self.assertEqual(self.sessions(), ["student"])
        with self.assertRaises(PermissionError):
            g.check_admin(db, "first", 1913, True, False)
        self.assertEqual(g.check_admin(db, "first", 1914, True, False), ("security", 10000))

    def test_lt03_recovery_invalidates_sessions_requires_fresh_rebound_and_no_self_approval(self):
        data = {"subject": "first", "ticket": "restore", "verified": True}
        with self.assertRaises(PermissionError):
            g.act(self.db, "first", "recover", data, 1080)
        with self.assertRaises(PermissionError):
            g.act(self.db, "second", "recover", {**data, "verified": False}, 1080)
        g.act(self.db, "second", "recover", data, 1080)
        self.assertEqual(self.sessions(), ["student"])
        self.assertEqual(g.role_for(self.db, "first", 1081), "")
        for rebound, stamp in [(False, 1082), (True, 1079), (True, None)]:
            with self.assertRaises(PermissionError):
                g.check_admin(self.db, "first", 1082, True, rebound, auth_time=stamp)
        self.assertEqual(g.check_admin(self.db, "first", 1082, True, True, auth_time=1081),
                         ("security", 10000))

    def test_lt10_separate_audit_export_permission_single_use(self):
        self.grant("auditor", "audit")
        self.grant("operator", "ops", "role2")
        for user in ("first", "operator"):
            with self.assertRaises(PermissionError):
                g.act(self.db, user, "request_export", {"ticket": "E1"}, 1200)
        g.act(self.db, "auditor", "request_export", {"ticket": "E1"}, 1201)
        with self.assertRaises(PermissionError):
            g.consume_export(self.db, "auditor", "E1", 1202)
        g.act(self.db, "first", "approve_export", {"ticket": "E1"}, 1203)
        with self.assertRaises(PermissionError):
            g.consume_export(self.db, "first", "E1", 1204)
        self.assertTrue(g.consume_export(self.db, "auditor", "E1", 1205))
        with self.assertRaises(PermissionError):
            g.consume_export(self.db, "auditor", "E1", 1206)

    def test_lt18_lt23_only_authorized_scope_revoked_earlier_event_not_applied_twice(self):
        data = {"subject": "first", "ticket": "U1", "domain": "all"}
        db = self.db
        self.assertTrue(g.trusted_event(db, "first", "student", "evt1", 1001))
        self.assertFalse(g.trusted_event(db, "first", "student", "evt1", 1002))
        self.assertEqual(self.sessions(), ["admin"])
        self.assertEqual(g.role_for(db, "first", 1003), "security")
        g.act(db, "second", "block", data, 1004)
        self.assertEqual(self.sessions(), [])
        self.assertFalse(g.role_for(db, "first", 1005))
        g.act(db, "second", "unblock", {**data, "ticket": "U2"}, 1006)
        self.assertTrue(g.is_blocked(db, "first", "student"))
        self.assertTrue(g.role_for(db, "first", 1007))
        g.trusted_event(db, "first", "all", "evt2", 1008)
        self.assertFalse(g.role_for(db, "first", 1009))
        self.assertTrue(g.is_blocked(db, "first", "student"))

    def test_lt23_admin_only_offboarding_does_not_touch_student(self):
        g.act(self.db, "second", "offboard", {"subject": "first", "ticket": "staffleft"}, 1100)
        self.assertFalse(g.is_blocked(self.db, "first", "student"))
        self.assertTrue(g.is_blocked(self.db, "first", "admin"))
        self.assertEqual(self.sessions(), ["student"])

    def test_lt03_offline_dual_control_no_login_no_replay_and_expiry(self):
        db = self.db
        events = []
        audit = lambda *args: events.append(args)
        for staff in ("first", "second"):
            for _ in range(5):
                with self.assertRaises(PermissionError):
                    g.check_admin(db, staff, 1100, False, False)
        a, b = Ed25519PrivateKey.generate(), Ed25519PrivateKey.generate()
        keys = [k.public_key().public_bytes_raw() for k in (a, b)]
        g.register_custodians(db, keys)
        challenge = g.emergency_request(db, "first", "R1", 1110, audit)
        with self.assertRaises(PermissionError):
            g.emergency_complete(db, "R1", {key: a.sign(challenge) for key in keys}, 1111, audit)
        signatures = {k: signer.sign(challenge) for k, signer in zip(keys, (a, b))}
        self.assertTrue(g.emergency_complete(db, "R1", signatures, 1112, audit))
        self.assertEqual(events[-1], ("emergency_rebind_required", "first", "R1"))
        self.assertEqual(g.role_for(db, "first", 1113), "")
        with self.assertRaises(PermissionError):
            g.emergency_complete(db, "R1", signatures, 1114, audit)
        with self.assertRaises(PermissionError):
            g.register_custodians(db, keys)
        self.assertTrue(g.check_admin(db, "first", 1115, True, True, auth_time=1115))
        new_keys = [Ed25519PrivateKey.generate().public_key().public_bytes_raw() for _ in range(2)]
        g.register_custodians(db, new_keys)
        with self.assertRaises(PermissionError):
            g.emergency_request(db, "second", "R2", 1115, audit)
        for _ in range(5):
            with self.assertRaises(PermissionError):
                g.check_admin(db, "first", 1116, False, False)
        g.emergency_request(db, "second", "R2", 1116, audit)
        with self.assertRaises(PermissionError):
            g.emergency_complete(db, "R2", signatures, 1716, audit)


class SyncTests(unittest.TestCase):
    def test_lt18_no_sync_vs_fallback_vs_hourly_query(self):
        health = g.SyncHealth()
        self.assertEqual(health.limit, 7200)
        self.assertFalse(health.probes_due(5000))
        self.assertFalse(health.query_due(0, 4000))
        health = g.SyncHealth(push=True, query=True)
        self.assertEqual(health.mode, "push")
        self.assertFalse(health.query_due(0, 4000))
        health.report("push", False, 10)
        health.report("push", False, 310)
        self.assertEqual(health.mode, "query")
        self.assertEqual(health.limit, 28800)
        self.assertTrue(health.query_due(0, 3600))
        self.assertFalse(health.query_due(1, 3600))

    def test_lt25_probe_retry_not_new_cycle_and_no_reextension(self):
        health = g.SyncHealth(push=True)
        self.assertEqual(health.report("push", False, 9000), 1)
        self.assertNotIn("push", health.probes_due(9009))
        self.assertIn("push", health.probes_due(9010))
        self.assertEqual(health.report("push", False, 9010), 1)
        self.assertEqual(health.deadline(0, 28800), (28800, 9300))
        self.assertEqual(health.report("push", True, 9020), 0)
        self.assertEqual(health.deadline(0, 28800), (28800, 0))
        self.assertEqual(health.report("push", False, 9400), 1)
        self.assertEqual(health.report("push", False, 9700), 2)
        self.assertEqual(health.deadline(0, 28800), (7200, 0))
        self.assertEqual(health.deadline(9100, 37900), (16300, 0))
        health.report("push", True, 9710)
        self.assertEqual(health.deadline(9100, 16300), (16300, 0))
