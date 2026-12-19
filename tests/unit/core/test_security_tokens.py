"""Token signing and verification, including tokens issued by older releases."""

import base64
import hashlib
import hmac
import json
import time
from datetime import timedelta

import jwt
import pytest

from app.core.config import settings
from app.core.security import create_access_token, create_refresh_token, verify_token

SECRET = "unit-test-secret-key-that-is-long-enough"


@pytest.fixture(autouse=True)
def _token_settings(monkeypatch):
    monkeypatch.setattr(settings, "secret_key", SECRET)
    monkeypatch.setattr(settings, "algorithm", "HS256")


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _raw_token(claims: dict, *, alg: str = "HS256", secret: str = SECRET) -> str:
    """Build a token by hand, so the test does not depend on any JWT library."""
    header = _b64(json.dumps({"alg": alg, "typ": "JWT"}).encode())
    signing_input = f"{header}.{_b64(json.dumps(claims).encode())}"
    if alg == "none":
        return f"{signing_input}."
    signature = hmac.new(secret.encode(), signing_input.encode(), hashlib.sha256)
    return f"{signing_input}.{_b64(signature.digest())}"


def _claims(**overrides) -> dict:
    now = int(time.time())
    claims = {
        "sub": "user-1",
        "type": "access",
        "iat": now,
        "exp": now + 60,
        "jti": "token-1",
    }
    claims.update(overrides)
    return {key: value for key, value in claims.items() if value is not None}


def test_round_trip():
    access = verify_token(create_access_token({"sub": "user-1"}))
    refresh = verify_token(create_refresh_token({"sub": "user-1"}), "refresh")

    assert (access["sub"], access["type"]) == ("user-1", "access")
    assert (refresh["sub"], refresh["type"]) == ("user-1", "refresh")


def test_accepts_standard_hs256_token_from_another_library():
    assert verify_token(_raw_token(_claims()))["sub"] == "user-1"


def test_accepts_token_issued_before_a_clock_correction():
    claims = _claims(iat=int(time.time()) + 30)

    assert verify_token(_raw_token(claims))["sub"] == "user-1"


def test_expired_token_raises_expired_error():
    token = create_access_token({"sub": "user-1"}, timedelta(seconds=-1))

    with pytest.raises(jwt.ExpiredSignatureError):
        verify_token(token)


@pytest.mark.parametrize(
    ("make_token", "error"),
    [
        pytest.param(lambda: "not-a-token", jwt.DecodeError, id="malformed"),
        pytest.param(
            lambda: _raw_token(_claims(), secret="x" * 40),
            jwt.InvalidSignatureError,
            id="wrong-secret",
        ),
        pytest.param(
            lambda: _raw_token(_claims(), alg="none"),
            jwt.InvalidAlgorithmError,
            id="alg-none",
        ),
        pytest.param(
            lambda: _raw_token(_claims(type="refresh")),
            jwt.InvalidTokenError,
            id="wrong-type",
        ),
        pytest.param(
            lambda: _raw_token(_claims(sub=None)),
            jwt.InvalidTokenError,
            id="missing-sub",
        ),
    ],
)
def test_rejects_invalid_tokens(make_token, error, caplog):
    with pytest.raises(error) as raised:
        verify_token(make_token())

    assert raised.type is error
    assert [record.exc_info for record in caplog.records if record.exc_info] == []
