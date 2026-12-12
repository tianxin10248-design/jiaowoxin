"""Synthetic campus synchronization without any external traffic."""
from contextlib import contextmanager
import hashlib
import hmac
import json
import os
import sqlite3
import unittest

import httpx
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from campus import governance, sync


PUSH = {"JWX_SYNC_PUSH_HEALTH_URL": "https://fixture.sjtu.edu.cn/ping",
        "JWX_SYNC_PUSH_SECRET": "p" * 32}
QUERY = {"JWX_SYNC_QUERY_HEALTH_URL": "https://fixture.sjtu.edu.cn/ready",
         "JWX_SYNC_QUERY_URL": "https://fixture.sjtu.edu.cn/check",
         "JWX_SYNC_QUERY_SECRET": "q" * 32}


class Store:
    preview = False
    time = 9000
    domain = "login"

    def __init__(self):
        self.db = sqlite3.connect(":memory:", check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.events = []
        self.db.execute("CREATE TABLE accounts(id TEXT,subject TEXT,domain TEXT,blocked INT DEFAULT 0,"
                        "closed INT DEFAULT 0,checked INT DEFAULT 0,uncertain INT DEFAULT 0)")
        self.db.execute("CREATE TABLE sessions(account TEXT,started INT,absolute INT)")
        governance.install(self.db)
        for domain in ("student", "admin"):
            self.db.execute("INSERT INTO accounts(id,subject,domain) VALUES(?,?,?)",
                            (domain, self.subject("fake-user"), domain))
        self.db.execute("INSERT INTO sessions VALUES('admin',0,28800),('student',8000,36800)")
        self.db.commit()

    def now(self):
        return self.time

    def subject(self, sub):
        return hashlib.sha256(sub.encode()).hexdigest()

    @contextmanager
    def tx(self):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            yield self.db

    def audit(self, db, actor, event, result, ticket=""):
        self.events.append((actor, event, result, ticket))

    def sessions(self):
        return dict(self.db.execute("SELECT account,absolute FROM sessions").fetchall())


class SyncTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.addCleanup(self.store.db.close)
        self.app = FastAPI()

        @self.app.middleware("http")
        async def domain(request, next_handler):
            request.state.domain = self.store.domain
            return await next_handler(request)

        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

    def setup_sync(self, env):
        with patch.dict(os.environ, env, clear=True):
            sync.install(self.app, self.store)

    def push(self, stamp=None, *, mutate=False, headers=None, event=None):
        stamp = str(self.store.now() if stamp is None else stamp)
        body = json.dumps(event or {"domain": "student", "sub": "fake-user", "event_id": "case-1"}).encode()
        signed = b"jwx-v1\ndisable\n" + stamp.encode() + b"\n" + body
        sig = "sha256=" + hmac.new(b"p" * 32, signed, hashlib.sha256).hexdigest()
        return self.client.post("/auth/events", content=body + (b" " if mutate else b""),
                                headers={"content-type": "application/json", "X-JWX-Timestamp": stamp,
                                         "X-JWX-Signature": sig, **(headers or {})}).status_code

    def test_default_disabled(self):
        self.setup_sync({})
        self.assertEqual(self.push(), 404)
        with patch.object(sync, "_contact") as net:
            sync.tick(self.store)
            net.assert_not_called()
        self.assertEqual(self.store.health.limit, 7200)

    def test_preview_forces_offline_and_production_rejects_unsafe_endpoint(self):
        with self.assertRaises(ValueError):
            self.setup_sync({**QUERY, "JWX_SYNC_QUERY_URL": "https://sjtu.edu.cn.invalid/check"})
        with self.assertRaises(ValueError):
            self.setup_sync({**QUERY, "JWX_SYNC_QUERY_URL": "http://fixture.sjtu.edu.cn/check"})
        self.store.preview = True
        self.setup_sync({**QUERY, **PUSH})
        self.assertEqual(self.push(), 404)
        with patch.object(sync, "_contact") as net:
            sync.tick(self.store)
            net.assert_not_called()

    def test_probe_and_query_require_explicit_json_no_redirect_or_environment_proxy(self):
        samples = [
            (204, b"", None, True),
            (200, b'{"healthy":true}', None, True),
            (200, b'{"eligible":true}', None, None),
            (200, b'{"eligible":false}', b"{}", False),
            (200, b'{"eligible":"false"}', b"{}", None),
            (200, b'{"eligible":true,"eligible":false}', b"{}", None),
            (302, b'{"eligible":true}', b"{}", None),
            (204, b"", b"{}", None),
        ]
        for status, content, body, expected in samples:
            @contextmanager
            def reply(method, url, **kwargs):
                self.assertFalse(kwargs["follow_redirects"])
                self.assertFalse(kwargs["trust_env"])
                self.assertEqual(method, "GET" if body is None else "POST")
                yield httpx.Response(status, content=content)

            with self.subTest(status=status, body=body), patch.object(sync.httpx, "stream", reply):
                self.assertIs(sync._contact(QUERY["JWX_SYNC_QUERY_URL"], body=body), expected)

    def test_lt18_webhook_checks_domain_mac_time_identity_schema_and_replay(self):
        self.setup_sync(PUSH)
        self.store.domain = "student"
        self.assertEqual(self.push(headers={"X-Forwarded-Host": "login.test"}), 404)
        self.store.domain = "login"
        self.assertEqual(self.push(mutate=True), 403)
        self.assertEqual(self.push(stamp=8939), 403)
        self.assertEqual(self.push(headers={"Origin": "https://login.test"}), 403)
        self.assertEqual(self.push(event={"event_id": "e", "domain": "all", "subject": "bad"}), 400)
        self.assertEqual(len(self.store.sessions()), 2)
        self.assertEqual(self.push(), 200)
        self.assertEqual(self.push(), 200)
        self.assertEqual(self.store.sessions(), {"admin": 28800})
        self.assertEqual(len(self.store.events), 1)
        self.assertNotIn("fake-user", repr(self.store.events))
        self.assertEqual(self.push(event={"event_id": "case-2", "domain": "all",
                                          "subject": self.store.subject("fake-user")}), 200)
        self.assertEqual(self.store.sessions(), {})

    def test_lt25_outage_with_retry_suspension_and_recovery_never_extends(self):
        store = self.store
        self.setup_sync(PUSH)
        with patch.object(sync, "_contact", side_effect=[None, True, None, None, True]):
            sync.tick(store)
            self.assertEqual(store.health.deadline(0, 28800), (28800, 9300))
            store.time += 10
            sync.tick(store)
            self.assertEqual(store.health.deadline(0, 28800), (28800, 0))
            store.time += 300
            sync.tick(store)
            self.assertEqual(len(store.sessions()), 2)
            store.time += 300
            sync.tick(store)
            self.assertEqual(store.sessions(), {"student": 15200})
            self.assertEqual(store.health.limit, 7200)
            store.time += 10
            sync.tick(store)
            self.assertEqual(store.sessions(), {"student": 15200})
            self.assertEqual(store.health.limit, 28800)
        self.assertIn("warning", [r[2] for r in store.events])
        self.assertIn("degraded", [r[2] for r in store.events])

    def test_lt18_query_minimal_fields_unknown_retry_and_hourly_cadence(self):
        store = self.store
        self.setup_sync(QUERY)
        queries = []
        outcomes = {"student": None, "admin": False}

        def contact(url, *, body=None, headers=None):
            self.assertFalse(store.db.in_transaction)
            if body is None:
                return True
            request = json.loads(body)
            self.assertEqual(set(request), {"subject", "domain"})
            self.assertEqual(request["subject"], store.subject("fake-user"))
            self.assertEqual(url, QUERY["JWX_SYNC_QUERY_URL"])
            self.assertEqual(headers["X-JWX-Signature"],
                             sync._signature(b"q" * 32, "query", str(store.now()), body))
            queries.append(request["domain"])
            return outcomes[request["domain"]]

        with patch.object(sync, "_contact", side_effect=contact):
            sync.tick(store)
            self.assertEqual(len(queries), 2)
            self.assertNotIn("admin", store.sessions())
            self.assertEqual(store.db.execute("SELECT uncertain FROM accounts WHERE id='student'").fetchone()[0], 1)
            outcomes["student"] = True
            store.time += 5
            sync.tick(store)
            self.assertEqual(len(queries), 2)
            store.time += 5
            sync.tick(store)
            self.assertEqual(len(queries), 3)
            self.assertEqual(store.db.execute("SELECT uncertain FROM accounts WHERE id='student'").fetchone()[0], 0)
            store.time += 3599
            sync.tick(store)
            self.assertEqual(len(queries), 3)
            store.time += 1
            sync.tick(store)
            self.assertEqual(len(queries), 4)
