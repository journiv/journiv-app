"""The Plus extras' state (sharing plan §5.9), the instance config's sharing
block, and the X-Journiv-Features guard (§5.10)."""

import asyncio
import base64
import json
import sys
import types
from datetime import datetime, timedelta, timezone

import pytest
from sqlmodel import Session, create_engine, select

import app.plus as plus
from app.core.access import entitlement as ent
from app.core.access.client_features import (
    ClientFeaturesMiddleware,
    client_supports_sharing,
    memberships_shown,
)
from app.core.access.entitlement import PlusExtrasState, get_plus_extras_entitlement
from app.models.base import BaseModel
from app.models.instance_detail import InstanceDetail

INSTALL_ID = "install-1"


def _license(**claim) -> str:
    claim.setdefault("install_id", INSTALL_ID)
    payload = base64.b64encode(json.dumps(claim).encode()).decode()
    return base64.b64encode(json.dumps({"payload": payload, "signature": "x"}).encode()).decode()


def _iso(days: float) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=days)).isoformat()


@pytest.fixture
def session():
    engine = create_engine("sqlite:///:memory:")
    BaseModel.metadata.create_all(engine)
    with Session(engine) as s:
        yield s


@pytest.fixture
def plus_with_sharing(monkeypatch):
    """An inline Plus build that declares sharing_v1, without the compiled
    signature module (so licences are read unverified)."""
    ent.clear_plus_extras_cache()
    monkeypatch.setattr(plus, "PLUS_AVAILABLE", True)
    monkeypatch.setattr(plus, "PLUS_MODE", "inline")
    version = types.ModuleType("app.plus._version")
    version.SUPPORTED_CORE_FEATURES = {"sharing_v1"}  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "app.plus.plus_features", None)  # import fails
    monkeypatch.setitem(sys.modules, "app.plus._version", version)
    monkeypatch.setitem(sys.modules, "app.plus.core.security", None)  # import fails
    yield
    ent.clear_plus_extras_cache()


def _store(session, signed_license):
    session.add(InstanceDetail(install_id=INSTALL_ID, signed_license=signed_license))
    session.commit()


def test_without_plus_the_extras_are_unavailable(session, monkeypatch):
    ent.clear_plus_extras_cache()
    monkeypatch.setattr(plus, "PLUS_AVAILABLE", False)
    result = get_plus_extras_entitlement(session)
    assert (result.state, result.reason) == (PlusExtrasState.UNAVAILABLE, "no_plus")
    ent.clear_plus_extras_cache()


def test_a_plus_build_without_sharing_is_outdated(session, monkeypatch):
    ent.clear_plus_extras_cache()
    monkeypatch.setattr(plus, "PLUS_AVAILABLE", True)
    monkeypatch.setattr(plus, "PLUS_MODE", "inline")
    monkeypatch.setitem(sys.modules, "app.plus.plus_features", None)
    monkeypatch.setitem(sys.modules, "app.plus._version", types.ModuleType("app.plus._version"))
    assert get_plus_extras_entitlement(session).reason == "plus_outdated"
    ent.clear_plus_extras_cache()


@pytest.mark.parametrize(
    ("features", "reason"),
    [
        (frozenset(), "plus_outdated"),  # an older sidecar: no sharing_v1, or no endpoint
        (None, "plus_unreachable"),
        (frozenset({"sharing_v1"}), "no_license"),  # gets past the handshake
    ],
)
def test_proxy_mode_asks_the_sidecar(session, monkeypatch, features, reason):
    ent.clear_plus_extras_cache()
    ent.clear_plus_capabilities_cache()
    monkeypatch.setattr(plus, "PLUS_AVAILABLE", True)
    monkeypatch.setattr(plus, "PLUS_MODE", "proxy")
    monkeypatch.setattr(plus, "PLUS_SERVICE_URL", "http://plus.example.com:8001")
    monkeypatch.setattr(ent, "_fetch_sidecar_features", lambda url: features)
    result = get_plus_extras_entitlement(session)
    assert (result.state, result.reason) == (PlusExtrasState.UNAVAILABLE, reason)
    ent.clear_plus_extras_cache()
    ent.clear_plus_capabilities_cache()


class _Response:
    def __init__(self, status_code, body=None):
        self.status_code = status_code
        self._body = body

    def json(self):
        if self._body is None:
            raise ValueError("no JSON")
        return self._body


@pytest.mark.parametrize(
    ("answer", "features"),
    [
        (_Response(200, {"version": "2.1.0", "features": ["sharing_v1"]}), frozenset({"sharing_v1"})),
        (_Response(200, {"version": "2.1.0", "features": []}), frozenset()),
        (_Response(404), frozenset()),
        (_Response(200), frozenset()),
        (_Response(503), None),
        (ent.httpx.ConnectError("refused"), None),
    ],
)
def test_reading_the_sidecar_answer(monkeypatch, answer, features):
    calls = []

    def fake_get(url, timeout):
        calls.append((url, timeout))
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(ent.httpx, "get", fake_get)
    assert ent._fetch_sidecar_features("http://plus.example.com:8001/") == features
    assert calls == [("http://plus.example.com:8001/api/v1/plus/capabilities", 2.0)]


def test_the_sidecar_answer_is_cached(monkeypatch):
    ent.clear_plus_capabilities_cache()
    answers = [None, frozenset({"sharing_v1"})]
    monkeypatch.setattr(ent, "_fetch_sidecar_features", lambda url: answers.pop(0))
    clock = [1000.0]
    monkeypatch.setattr(ent.time, "monotonic", lambda: clock[0])
    assert ent._sidecar_features("http://plus.example.com") is None
    clock[0] += ent.CAPABILITIES_RETRY_SECONDS - 1
    assert ent._sidecar_features("http://plus.example.com") is None  # still cached
    clock[0] += 2  # a failure is retried after thirty seconds
    assert ent._sidecar_features("http://plus.example.com") == frozenset({"sharing_v1"})
    clock[0] += ent.CAPABILITIES_CACHE_SECONDS - 1
    assert ent._sidecar_features("http://plus.example.com") == frozenset({"sharing_v1"})
    assert answers == []
    ent.clear_plus_capabilities_cache()


@pytest.mark.parametrize(
    ("claim", "state", "reason"),
    [
        (None, PlusExtrasState.UNAVAILABLE, "no_license"),
        ({"tier": "member", "signed_license_expires_at": _iso(30)}, PlusExtrasState.EXPIRED, "tier"),
        ({"tier": "supporter", "signed_license_expires_at": _iso(30)}, PlusExtrasState.ACTIVE, None),
        ({"tier": "believer", "signed_license_expires_at": _iso(-3)}, PlusExtrasState.GRACE, None),
        (
            {
                "tier": "supporter",
                "signed_license_expires_at": _iso(-20),
                "subscription_expires_at": _iso(-30),
            },
            PlusExtrasState.EXPIRED,
            "expired",
        ),
    ],
)
def test_licence_states(session, plus_with_sharing, claim, state, reason):
    _store(session, _license(**claim) if claim else None)
    result = get_plus_extras_entitlement(session)
    assert (result.state, result.reason) == (state, reason)
    assert result.available == (state in (PlusExtrasState.ACTIVE, PlusExtrasState.GRACE))
    if state is PlusExtrasState.GRACE:
        assert result.grace_until is not None


def test_inline_mode_rejects_a_bad_signature(session, plus_with_sharing, monkeypatch):
    security = types.ModuleType("app.plus.core.security")

    def verify(**_kwargs):
        raise ValueError("bad signature")

    security.verify_license_signature = verify  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "app.plus.core.security", security)
    _store(session, None)
    instance = session.exec(select(InstanceDetail)).one()
    for expires in (30, -3):  # current, or within the grace period
        ent.clear_plus_extras_cache()
        instance.signed_license = _license(tier="supporter", signed_license_expires_at=_iso(expires))
        session.add(instance)
        session.commit()
        result = get_plus_extras_entitlement(session)
        assert (result.state, result.reason) == (PlusExtrasState.EXPIRED, "tier")


def test_inline_mode_verifies_without_the_dates_so_grace_applies(session, plus_with_sharing, monkeypatch):
    seen = {}
    claim = {"install_id": INSTALL_ID, "tier": "supporter", "signed_license_expires_at": _iso(-3)}

    def verify(**kwargs):
        seen.update(kwargs)
        return dict(claim)

    security = types.ModuleType("app.plus.core.security")
    security.verify_license_signature = verify  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "app.plus.core.security", security)
    _store(session, "signed")
    result = get_plus_extras_entitlement(session)
    assert result.state is PlusExtrasState.GRACE
    assert seen == {"signed_license_base64": "signed", "install_id": INSTALL_ID, "check_expiry": False}


def test_the_answer_is_cached_until_cleared(session, plus_with_sharing):
    assert get_plus_extras_entitlement(session).reason == "no_license"
    _store(session, _license(tier="supporter", signed_license_expires_at=_iso(30)))
    assert get_plus_extras_entitlement(session).reason == "no_license"
    ent.clear_plus_extras_cache()
    assert get_plus_extras_entitlement(session).state is PlusExtrasState.ACTIVE


# --- instance config -------------------------------------------------------------------------


def test_instance_config_announces_sharing(session, monkeypatch):
    from app.api.v1.endpoints import instance_config
    from app.core.config import settings

    ent.clear_plus_extras_cache()
    monkeypatch.setattr(plus, "PLUS_AVAILABLE", False)
    monkeypatch.setattr(settings, "sharing_enabled", False)
    config = asyncio.run(instance_config.get_instance_config(session))
    assert "sharing_v1" in config.capabilities
    assert config.sharing is not None
    assert config.sharing.model_dump() == {
        "enabled": False,
        "plus_extras": "unavailable",
        "grace_until": None,
        "reason": "no_plus",
    }
    ent.clear_plus_extras_cache()


# --- X-Journiv-Features ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("header", "supported"),
    [
        (None, False),
        ("", False),
        ("vault_v1", False),
        ("sharing_v1", True),
        (" vault_v1 , SHARING_V1 ", True),
        ("sharing_v10", False),
    ],
)
def test_header_parsing(header, supported):
    assert client_supports_sharing(header) is supported


@pytest.mark.parametrize(("headers", "shown"), [([], False), ([(b"x-journiv-features", b"sharing_v1")], True)])
def test_middleware_sets_the_flag_for_the_request_only(headers, shown):
    seen = []

    async def inner(scope, receive, send):
        seen.append(memberships_shown())

    middleware = ClientFeaturesMiddleware(inner)
    asyncio.run(middleware({"type": "http", "headers": headers}, None, None))
    assert seen == [shown]
    # Outside a request (exports, Celery) memberships count
    assert memberships_shown() is True
