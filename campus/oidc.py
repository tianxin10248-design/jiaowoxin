"""OIDC confidential client used only by the central login host.

The host creates state, nonce and verifier per request, binds them to a browser
and account domain, then atomically consumes state before calling exchange().
Neither a school token nor its raw claims are returned to the application.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import time
from dataclasses import dataclass, field
from urllib.parse import quote_plus, urlencode, urlsplit

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

_INVALID = "无法验证本次学校认证，请重新登录。"
_UNAVAILABLE = "学校认证服务暂不可用。"
_SKEW = 30


def _https(url: str) -> None:
    parts = urlsplit(url)
    if (parts.scheme != "https" or not parts.hostname or parts.username is not None
            or parts.port == 0 or not url.isascii() or not url.isprintable()
            or any(ch in url for ch in ("?", "#", "\\", " "))):
        raise ValueError(_INVALID)


def _challenge(verifier: str) -> str:
    if not isinstance(verifier, str) or not re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", verifier):
        raise ValueError(_INVALID)
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


def _opaque(value: str) -> None:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9._~-]{22,256}", value):
        raise ValueError(_INVALID)


def _request(client: httpx.Client, url: str, **kwargs) -> dict:
    """Keep response bodies, credentials and addresses out of exception messages."""
    try:
        with client.stream("POST" if kwargs else "GET", url, **kwargs) as response:
            if response.status_code == 400 and kwargs:
                raise ValueError(_INVALID)
            if response.status_code != 200:
                raise RuntimeError(_UNAVAILABLE)
            buf = bytearray()
            for chunk in response.iter_bytes():
                buf.extend(chunk)
                if len(buf) > 256 * 1024:
                    raise RuntimeError(_UNAVAILABLE)
            data = json.loads(buf)
    except (httpx.HTTPError, json.JSONDecodeError, UnicodeError, RecursionError, OSError):
        raise RuntimeError(_UNAVAILABLE) from None
    except ValueError:
        raise ValueError(_INVALID) from None
    if not isinstance(data, dict):
        raise RuntimeError(_UNAVAILABLE)
    return data


def _key(client: httpx.Client, token: str, jwks_uri: str) -> rsa.RSAPublicKey:
    header = jwt.get_unverified_header(token)
    kid = header.get("kid")
    if (not isinstance(kid, str) or not kid or len(kid) > 256
            or header.get("alg") != "RS256" or header.get("typ", "JWT") != "JWT"
            or {"crit", "jku", "jwk", "x5u", "x5c", "b64"}.intersection(header)):
        raise ValueError(_INVALID)
    # The only key source is the operator-configured JWKS endpoint.
    keys = _request(client, jwks_uri).get("keys")
    if not isinstance(keys, list):
        raise RuntimeError(_UNAVAILABLE)
    matches = [k for k in keys if isinstance(k, dict) and k.get("kid") == kid]
    if len(matches) != 1:
        raise ValueError(_INVALID)
    key = matches[0]
    if (key.get("kty") != "RSA" or key.get("use", "sig") != "sig"
            or key.get("alg", "RS256") != "RS256" or key.get("key_ops", ["verify"]) != ["verify"]
            or "d" in key):
        raise ValueError(_INVALID)
    public = jwt.algorithms.RSAAlgorithm.from_jwk(key)
    if not isinstance(public, rsa.RSAPublicKey) or public.key_size < 2048:
        raise ValueError(_INVALID)
    return public


@dataclass(frozen=True)
class OIDC:
    issuer: str
    client_id: str
    client_secret: str = field(repr=False)
    authorization_endpoint: str
    token_endpoint: str
    jwks_uri: str
    redirect_uri: str
    can_force: bool = False
    end_session_endpoint: str = ""
    post_logout_redirect_uri: str = ""
    mfa_acr: str = ""
    rebound_claim: str = ""
    student_claim: str = "student_active"
    admin_claim: str = "staff_active"
    student_until: str = "student_until"
    admin_until: str = "staff_until"
    transport: httpx.BaseTransport | None = field(default=None, repr=False, compare=False)

    def __post_init__(self):
        for url in (self.issuer, self.authorization_endpoint, self.token_endpoint,
                    self.jwks_uri, self.redirect_uri):
            _https(url)
        if self.end_session_endpoint:
            _https(self.end_session_endpoint)
            _https(self.post_logout_redirect_uri)
        if (not self.client_id.strip() or not self.client_secret.strip()
                or not self.student_claim or not self.admin_claim
                or self.student_claim == self.admin_claim
                or self.rebound_claim in {"iat", "auth_time", "exp", "nbf"}):
            raise ValueError(_INVALID)

    @classmethod
    def from_env(cls) -> OIDC:
        prefix = "JWX_OIDC_"
        required = ("issuer", "client_id", "client_secret", "authorization_endpoint",
                    "token_endpoint", "jwks_uri", "redirect_uri")
        optional = ("end_session_endpoint", "post_logout_redirect_uri", "mfa_acr",
                    "rebound_claim", "student_claim", "admin_claim", "student_until", "admin_until")
        try:
            config = {k: os.environ[prefix + k.upper()] for k in required}
            for k in optional:
                if prefix + k.upper() in os.environ:
                    config[k] = os.environ[prefix + k.upper()]
            return cls(**config, can_force=os.getenv(prefix + "CAN_FORCE") == "1")
        except (KeyError, TypeError, ValueError):
            raise RuntimeError("学校认证配置缺失或无效。") from None

    def _check(self, nonce, verifier, redirect_uri, force, domain):
        if type(force) is not bool or domain not in ("student", "admin") or redirect_uri != self.redirect_uri:
            raise ValueError(_INVALID)
        if force and not self.can_force:
            raise RuntimeError(_UNAVAILABLE)
        _opaque(nonce)
        return _challenge(verifier)

    def authorize(self, *, state: str, nonce: str, verifier: str, redirect_uri: str,
                  force: bool, domain: str) -> str:
        _opaque(state)
        challenge = self._check(nonce, verifier, redirect_uri, force, domain)
        params = dict(response_type="code", client_id=self.client_id, scope="openid",
                      redirect_uri=self.redirect_uri, state=state, nonce=nonce,
                      code_challenge=challenge, code_challenge_method="S256")
        if force:
            params.update(prompt="login", max_age="0")
        if domain == "admin" and self.mfa_acr:
            params["acr_values"] = self.mfa_acr
        return self.authorization_endpoint + "?" + urlencode(params)

    def exchange(self, *, code: str, nonce: str, verifier: str, redirect_uri: str,
                 force: bool, started: int, domain: str) -> dict:
        self._check(nonce, verifier, redirect_uri, force, domain)
        if (not isinstance(code, str) or not code.strip() or len(code) > 4096
                or not code.isascii() or not code.isprintable()):
            raise ValueError(_INVALID)
        data = dict(grant_type="authorization_code", code=code,
                    redirect_uri=self.redirect_uri, code_verifier=verifier)
        try:
            # The client and all provider credentials are scoped to this exchange.
            with httpx.Client(transport=self.transport, timeout=5, follow_redirects=False,
                              trust_env=False) as client:
                reply = _request(client, self.token_endpoint, data=data,
                                 auth=(quote_plus(self.client_id), quote_plus(self.client_secret)))
                token = reply.get("id_token")
                if not isinstance(token, str) or len(token) > 32768 or "error" in reply:
                    raise ValueError(_INVALID)
                client.cookies.clear()
                key = _key(client, token, self.jwks_uri)
            claims = jwt.decode(token, key, algorithms=["RS256"], issuer=self.issuer,
                                audience=self.client_id, leeway=_SKEW,
                                options={"require": ["iss", "aud", "sub", "iat", "exp", "nonce"]})
            return self._identity(claims, nonce, started, force, domain)
        except (jwt.PyJWTError, ValueError, TypeError, AttributeError, KeyError,
                OverflowError, RecursionError):
            raise ValueError(_INVALID) from None

    def _identity(self, claims: dict, nonce: str, started: int, force: bool, domain: str) -> dict:
        now = int(time.time())
        sub = claims["sub"]
        if (not isinstance(sub, str) or not sub.strip() or len(sub) > 255
                or not sub.isascii() or not sub.isprintable()
                or claims["iss"] != self.issuer
                or claims["aud"] not in (self.client_id, [self.client_id])
                or claims.get("azp", self.client_id) != self.client_id
                or not hmac.compare_digest(claims["nonce"], nonce)):
            raise ValueError(_INVALID)
        for name in ("iat", "exp", "auth_time", "nbf"):
            if name in claims and (type(claims[name]) is not int or claims[name] < 0):
                raise ValueError(_INVALID)
        auth_time = claims.get("auth_time", 0)
        if (claims["iat"] < started - _SKEW or claims["exp"] <= claims["iat"]
                or auth_time > min(now, claims["iat"]) + _SKEW
                or (force and (not auth_time or auth_time < started))):
            raise ValueError(_INVALID)
        admin = domain == "admin"
        active = claims.get(self.admin_claim if admin else self.student_claim)
        until = claims.get(self.admin_until if admin else self.student_until, 0)
        if type(active) is not bool or type(until) is not int or not 0 <= until <= 253402300799:
            raise ValueError(_INVALID)
        mfa = bool(admin and self.mfa_acr and claims.get("acr") == self.mfa_acr)
        reset_at = claims.get(self.rebound_claim) if self.rebound_claim else None
        rebound = bool(mfa and force and type(reset_at) is int
                       and started <= reset_at <= min(now, claims["iat"]) + _SKEW)
        return {"sub": sub, "eligible": active and (not until or until > now),
                "until": until, "auth_time": auth_time, "mfa": mfa, "rebound": rebound}

    def logout(self, *, state: str, redirect_uri: str) -> str | None:
        if not self.end_session_endpoint:
            return None
        _opaque(state)
        if redirect_uri != self.post_logout_redirect_uri:
            raise ValueError(_INVALID)
        return self.end_session_endpoint + "?" + urlencode({
            "client_id": self.client_id,
            "post_logout_redirect_uri": self.post_logout_redirect_uri,
            "state": state,
        })
