"""A rejected OIDC token must give a clear 400, not a server error."""

import time

import pytest
from authlib.integrations.starlette_client import StarletteOAuth2App
from fastapi.testclient import TestClient
from joserfc import jwt
from joserfc.jwk import RSAKey

from app.core.config import settings
from app.core.oidc import oauth
from app.main import app

ISSUER = "https://idp.example"
KEY = RSAKey.generate_key(2048, parameters={"kid": "provider"})
OTHER_KEY = RSAKey.generate_key(2048, parameters={"kid": "provider"})


def _id_token(key=KEY, kid="provider", **changes) -> str:
    now = int(time.time())
    claims = {
        "iss": ISSUER,
        "sub": "user-1",
        "aud": "journiv",
        "nonce": "expected-nonce",
        "iat": now,
        "exp": now + 300,
        "email": "oidc@example.com",
    } | changes
    return jwt.encode({"alg": "RS256", "kid": kid}, claims, key)


def _tampered() -> str:
    header, payload, signature = _id_token().split(".")
    return f"{header}.{payload}.{'A' * len(signature)}"


class _Cache:
    def get(self, key):
        return {"nonce": "expected-nonce", "verifier": "verifier"} if key == "oidc:state" else None

    def getdel(self, key):
        return self.get(key)


@pytest.fixture
def callback(monkeypatch):
    """Call the callback as if the provider had returned `id_token`."""
    client = StarletteOAuth2App(
        oauth.framework_integration_cls(oauth, None),
        name="journiv_oidc",
        client_id="journiv",
        client_secret="test",
    )

    async def get_state_data(_session, _state):
        return {"nonce": "expected-nonce", "redirect_uri": "https://journiv.example/cb"}

    async def clear_state_data(_session, _state):
        return None

    async def metadata():
        return {"issuer": ISSUER, "id_token_signing_alg_values_supported": ["RS256"]}

    async def jwks(force=False):  # noqa: ARG001
        return {"keys": [KEY.as_dict(private=False)]}

    monkeypatch.setattr(client.framework, "get_state_data", get_state_data)
    monkeypatch.setattr(client.framework, "clear_state_data", clear_state_data)
    monkeypatch.setattr(client, "load_server_metadata", metadata)
    monkeypatch.setattr(client, "fetch_jwk_set", jwks)
    monkeypatch.setattr(oauth, "journiv_oidc", client, raising=False)
    monkeypatch.setattr(settings, "oidc_enabled", True)
    monkeypatch.setattr(settings, "oidc_require_verified_email", True)
    monkeypatch.setattr(app.state, "cache", _Cache(), raising=False)

    def call(id_token):
        async def fetch_access_token(**_kwargs):
            return {"access_token": "access", "id_token": id_token}

        monkeypatch.setattr(client, "fetch_access_token", fetch_access_token)
        # No context manager: the app's startup tasks are not needed here.
        http = TestClient(app, base_url="https://localhost", raise_server_exceptions=False)
        return http.get("/api/v1/auth/oidc/callback?state=state&code=code", follow_redirects=False)

    return call


@pytest.mark.parametrize(
    "make_token",
    [
        pytest.param(_tampered, id="tampered signature"),
        pytest.param(lambda: _id_token(key=OTHER_KEY), id="signed with another key"),
        pytest.param(lambda: _id_token(kid="unknown"), id="unknown key id"),
        pytest.param(lambda: _id_token(nonce="other"), id="wrong nonce"),
        pytest.param(lambda: _id_token(aud="someone-else"), id="wrong audience"),
        pytest.param(lambda: _id_token(iss="https://evil.example"), id="wrong issuer"),
        pytest.param(lambda: _id_token(exp=int(time.time()) - 3600), id="expired"),
        pytest.param(lambda: "not-a-token", id="malformed"),
    ],
)
def test_rejected_token_returns_400(callback, make_token):
    response = callback(make_token())

    assert response.status_code == 400, response.text
    assert response.json()["detail"] == "OIDC authentication failed: invalid ID token"


def test_valid_token_gets_past_token_validation(callback):
    """The next check rejects this login, so the token itself was accepted."""
    response = callback(_id_token())

    assert response.status_code == 403, response.text
    assert response.json()["detail"] == "Email not verified by identity provider"
