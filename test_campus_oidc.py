"""All authentication data below is synthetic. No school or network access."""
import json
import os
import time
import unittest
from dataclasses import replace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

from campus.oidc import OIDC


class CampusOIDCTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(cls.key.public_key()))
        cls.jwk.update(kid="example", alg="RS256", use="sig", key_ops=["verify"])

    def setUp(self):
        self.requests = []
        self.now = int(time.time())
        self.keys = [self.jwk]
        self.oidc = OIDC(
            issuer="https://school.example", client_id="gateway",
            client_secret="fixture-secret", authorization_endpoint="https://school.example/authorize",
            token_endpoint="https://school.example/token", jwks_uri="https://keys.example/jwks",
            redirect_uri="https://login.example/auth/callback", can_force=True,
            end_session_endpoint="https://school.example/logout",
            post_logout_redirect_uri="https://login.example/auth/signed-out",
            mfa_acr="urn:example:mfa", rebound_claim="rebound_at",
            transport=httpx.MockTransport(self.transport),
        )
        # PKCE verifier/challenge test vector from RFC 7636 Appendix B.
        self.verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        self.request = dict(verifier=self.verifier, redirect_uri=self.oidc.redirect_uri,
                            domain="student", force=False, nonce="N" * 32)
        self.claims = dict(iss=self.oidc.issuer, sub="synthetic-sub", aud="gateway",
                           nonce=self.request["nonce"], iat=self.now, exp=self.now + 90,
                           student_active=True, student_until=self.now+600, staff_active=True,
                           name="ignored", email="ignored@example.invalid")
        self.token = self.signed()

    def signed(self, claims=None, key=None, headers=None):
        return jwt.encode(claims or self.claims, key or self.key,
                          algorithm="RS256", headers=headers or {"kid": "example"})

    def transport(self, request):
        self.requests.append(request)
        if str(request.url) == self.oidc.token_endpoint:
            self.assertEqual(request.method, "POST")
            self.assertTrue(request.headers["authorization"].startswith("Basic "))
            self.assertEqual(parse_qs(request.content.decode()), {
                "grant_type": ["authorization_code"], "code": ["one-time-code"],
                "redirect_uri": [self.oidc.redirect_uri], "code_verifier": [self.verifier]})
            return httpx.Response(200, headers={"set-cookie": "discard=me"},
                                  json={"id_token": self.token, "access_token": "discard-me"})
        self.assertEqual(str(request.url), self.oidc.jwks_uri)
        self.assertEqual(request.method, "GET")
        self.assertNotIn("authorization", request.headers)
        self.assertNotIn("cookie", request.headers)
        return httpx.Response(200, json={"keys": self.keys})

    def exchange(self, provider=None, **overrides):
        return (provider or self.oidc).exchange(code="one-time-code", started=self.now,
                                               **(self.request | overrides))

    def test_callback_minimal_signed_identity_and_pkce(self):
        url = self.oidc.authorize(**self.request, state="S"*32)
        self.assertNotIn(self.verifier, url)
        self.assertNotIn("fixture-secret", repr(self.oidc) + url)
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query["code_challenge"], ["E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"])
        self.assertEqual(query["code_challenge_method"], ["S256"])
        self.assertEqual(query["nonce"], [self.request["nonce"]])
        self.assertEqual(query["state"], ["S"*32])
        self.assertEqual(query["scope"], ["openid"])
        self.assertNotIn("prompt", query)
        self.assertEqual(self.exchange(), dict(
            sub="synthetic-sub", eligible=True, until=self.now+600,
            mfa=False, rebound=False, auth_time=0))

    def test_forced_reauthentication_and_admin_evidence(self):
        self.request.update(domain="admin", force=True)
        query = parse_qs(urlsplit(self.oidc.authorize(**self.request, state="S"*32)).query)
        self.assertEqual(query["max_age"], ["0"])
        self.assertEqual(query["prompt"], ["login"])
        self.assertEqual(query["acr_values"], ["urn:example:mfa"])
        with self.assertRaises(ValueError):
            self.exchange()  # no auth_time, even though iat is current
        self.claims.update(auth_time=self.now-1)
        self.token = self.signed()
        with self.assertRaises(ValueError):
            self.exchange()
        self.claims.update(auth_time=self.now, amr=["mfa"])
        self.token = self.signed()
        self.assertFalse(self.exchange()["mfa"])
        self.claims.update(acr=self.oidc.mfa_acr, rebound_at=self.now-1)
        self.token = self.signed()
        self.assertTrue(self.exchange()["mfa"])
        self.assertFalse(self.exchange()["rebound"])
        self.claims.update(rebound_at=self.now)
        self.token = self.signed()
        self.assertTrue(self.exchange()["rebound"])
        self.assertFalse(self.exchange(force=False)["rebound"])
        self.assertFalse(self.exchange(domain="student")["mfa"])
        with self.assertRaises(RuntimeError):
            self.exchange(provider=replace(self.oidc, can_force=False))

    def test_domain_eligibility_requires_signed_boolean_and_deadline(self):
        self.assertEqual(self.exchange(domain="admin")["until"], 0)
        for bad in ({"student_active": "false"}, {"student_active": 1}, {"student_until": False},
                    {"student_until": None}, {"student_until": -1}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.token = self.signed(self.claims | bad)
                self.exchange()
        for disabled in ({"student_active": False}, {"student_until": self.now-1}):
            self.token = self.signed(self.claims | disabled)
            self.assertFalse(self.exchange()["eligible"])
            self.assertTrue(self.exchange(domain="admin")["eligible"])

    def test_token_signature_claims_and_target_rejections(self):
        for invalid in (
            {"iss": "https://school.exampl"}, {"iss": "https://school.example/"},
            {"nonce": "X"*32}, {"azp": "unexpected"}, {"aud": "other-client"},
            {"aud": ["gateway", "other-client"]}, {"sub": ""}, {"sub": "s"*256},
            {"exp": self.now-61}, {"iat": self.now-61}, {"iat": self.now+200},
            {"iat": str(self.now)}, {"auth_time": self.now+95}, {"nbf": self.now+150},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.token = self.signed(self.claims | invalid)
                self.exchange()
        for missing in ("exp", "iss", "aud", "iat", "nonce", "sub", "student_active"):
            with self.subTest(missing=missing), self.assertRaises(ValueError):
                self.token = self.signed({k: v for k, v in self.claims.items() if k != missing})
                self.exchange()
        with self.assertRaises(ValueError):
            self.exchange(redirect_uri=self.oidc.redirect_uri+"?target=other")
        with self.assertRaises(ValueError):
            self.exchange(domain="unknown")
        with self.assertRaises(ValueError):
            self.exchange(verifier="short")
        for token in (
            jwt.encode(self.claims, None, algorithm="none", headers={"kid": "example"}),
            jwt.encode(self.claims, "a"*48, algorithm="HS256", headers={"kid": "example"}),
            self.signed(key=self.other_key), self.signed(headers={"kid": "other"}),
            self.signed(headers={"kid": "example", "jku": "https://other.example/jwks"}),
            self.signed(headers={"kid": "example", "typ": "at+jwt"}),
        ):
            with self.assertRaises(ValueError):
                self.token = token
                self.exchange()

    def test_key_usage_ambiguity_and_restrictions(self):
        for keys in ([], [self.jwk, self.jwk], [self.jwk | {"use": "enc"}],
                     [self.jwk | {"key_ops": ["sign"]}], [self.jwk | {"alg": "RS512"}]):
            self.keys = keys
            with self.assertRaises(ValueError):
                self.exchange()

    def test_unavailable_or_redirected_dependency_stays_closed(self):
        def reject_redirect(request):
            self.assertEqual(request.url, self.oidc.token_endpoint)
            return httpx.Response(307, headers={"location": "https://other.example"})
        with self.assertRaises(RuntimeError) as caught:
            self.exchange(provider=replace(self.oidc, transport=httpx.MockTransport(reject_redirect)))
        self.assertNotIn("one-time-code", str(caught.exception))

    def test_slo_uses_only_public_client_identifier_and_fixed_target(self):
        state = "T"*32
        url = self.oidc.logout(state=state, redirect_uri=self.oidc.post_logout_redirect_uri)
        self.assertEqual(parse_qs(urlsplit(url).query), {
            "client_id": ["gateway"], "state": [state],
            "post_logout_redirect_uri": [self.oidc.post_logout_redirect_uri]})
        with self.assertRaises(ValueError):
            self.oidc.logout(state=state, redirect_uri="https://other.example/")
        self.assertIsNone(replace(self.oidc, end_session_endpoint="").logout(
            state=state, redirect_uri=self.oidc.post_logout_redirect_uri))

    def test_config_uses_explicit_https_targets_and_no_secret_in_errors(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(RuntimeError):
                OIDC.from_env()
            for name in ("issuer", "client_id", "client_secret", "authorization_endpoint",
                         "token_endpoint", "jwks_uri", "redirect_uri"):
                os.environ["JWX_OIDC_"+name.upper()] = getattr(self.oidc, name)
            self.assertFalse(OIDC.from_env().can_force)
            os.environ["JWX_OIDC_CAN_FORCE"] = "1"
            self.assertTrue(OIDC.from_env().can_force)
            for bad in ("http://school.example", "https://client:secret@school.example",
                        "https://school.example?x", "https://school.example#token"):
                os.environ["JWX_OIDC_ISSUER"] = bad
                with self.assertRaises(RuntimeError) as captured:
                    OIDC.from_env()
                self.assertNotIn("secret", str(captured.exception))


if __name__ == "__main__":
    unittest.main()
