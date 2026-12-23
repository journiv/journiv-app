"""The Plus extras' state (sharing plan §5.9), the instance config's sharing
block, and the X-Journiv-Features guard (§5.10)."""

import asyncio
import base64
import json
import sys
import types
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlmodel import Session, create_engine, select

import app.plus as plus
from app.core import plus_sidecar
from app.core.access import entitlement as ent
from app.core.access.client_features import (
    ClientFeaturesMiddleware,
    client_supports_sharing,
    memberships_shown,
)
from app.core.access.entitlement import PlusExtrasState, get_plus_extras_entitlement
from app.core.plus_capability import plus_license_is_current
from app.core.plus_sidecar import SidecarStatus
from app.models.base import BaseModel
from app.models.instance_detail import InstanceDetail

INSTALL_ID = "install-1"


def _license(**claim) -> str:
    claim.setdefault("install_id", INSTALL_ID)
    payload = base64.b64encode(json.dumps(claim).encode()).decode()
    return base64.b64encode(json.dumps({"payload": payload, "signature": "x"}).encode()).decode()


def _verify(signed_license_base64, install_id, check_expiry=True):
    envelope = json.loads(base64.b64decode(signed_license_base64))
    return json.loads(base64.b64decode(envelope["payload"]))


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
    signature module: a stand-in reads the claim and accepts any signature."""
    ent.clear_plus_extras_cache()
    monkeypatch.setattr(plus, "PLUS_AVAILABLE", True)
    monkeypatch.setattr(plus, "PLUS_MODE", "inline")
    version = types.ModuleType("app.plus._version")
    version.SUPPORTED_CORE_FEATURES = {"sharing_v1"}  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "app.plus.plus_features", None)  # import fails
    monkeypatch.setitem(sys.modules, "app.plus._version", version)
    security = types.ModuleType("app.plus.core.security")
    security.verify_license_signature = _verify  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "app.plus.core.security", security)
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


@pytest.fixture
def proxy_mode(monkeypatch):
    ent.clear_plus_extras_cache()
    monkeypatch.setattr(plus, "PLUS_AVAILABLE", True)
    monkeypatch.setattr(plus, "PLUS_MODE", "proxy")
    monkeypatch.setattr(plus, "PLUS_SERVICE_URL", SIDECAR)
    yield
    ent.clear_plus_extras_cache()


SIDECAR = "http://plus.example.com:8001"
SHARING = frozenset({"sharing_v1"})


@pytest.mark.parametrize(
    ("status", "state", "reason"),
    [
        (None, "unavailable", "plus_unreachable"),
        (SidecarStatus(), "unavailable", "plus_outdated"),
        (SidecarStatus(features=SHARING), "unavailable", "plus_outdated"),
        (
            SidecarStatus(features=SHARING, sharing_state="expired", sharing_reason="invalid_license"),
            "expired",
            "invalid_license",
        ),
        (SidecarStatus(features=SHARING, sharing_state="active"), "active", None),
    ],
)
def test_proxy_mode_goes_by_what_the_sidecar_verified(
    session, proxy_mode, monkeypatch, status, state, reason
):
    # A licence this process can't verify, written straight into the database
    _store(session, _license(tier="supporter", signed_license_expires_at=_iso(300)))
    monkeypatch.setattr(plus_sidecar, "_fetch", lambda url: status)
    result = get_plus_extras_entitlement(session)
    assert (result.state, result.reason) == (state, reason)


def test_public_pdfs_need_a_licence_plus_accepts(session, proxy_mode, monkeypatch):
    current = _license(tier="member", signed_license_expires_at=_iso(3))
    status = [SidecarStatus(license_valid=True)]
    monkeypatch.setattr(plus_sidecar, "_fetch", lambda url: status[0])
    assert plus_license_is_current(session) is False  # none installed
    _store(session, current)
    for answer, allowed in (
        (SidecarStatus(license_valid=True), True),
        (SidecarStatus(license_valid=False), False),
        (None, False),
        (SidecarStatus(), True),  # too old to say: the claim's own dates
    ):
        plus_sidecar.clear()
        status[0] = answer
        assert plus_license_is_current(session) is allowed


def test_public_pdfs_inline(session, plus_with_sharing, monkeypatch):
    _store(session, _license(tier="member", signed_license_expires_at=_iso(3)))
    assert plus_license_is_current(session) is True
    monkeypatch.setitem(sys.modules, "app.plus.core.security", None)  # import fails
    assert plus_license_is_current(session) is False


class _Response:
    def __init__(self, status_code, body=None):
        self.status_code = status_code
        self._body = body

    def json(self):
        if self._body is None:
            raise ValueError("no JSON")
        return self._body


@pytest.mark.parametrize(
    ("answer", "status"),
    [
        (_Response(200, {"version": "2.1.0", "features": ["sharing_v1"]}), SidecarStatus(features=SHARING)),
        (
            _Response(
                200,
                {
                    "features": ["sharing_v1"],
                    "license_valid": False,
                    "sharing": {
                        "state": "grace",
                        "reason": None,
                        "grace_until": "2026-01-02T03:04:05Z",
                    },
                },
            ),
            SidecarStatus(
                features=SHARING,
                license_valid=False,
                sharing_state="grace",
                sharing_grace_until=datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc),
            ),
        ),
        (_Response(200, {"features": None, "sharing": "?"}), SidecarStatus()),
        (_Response(200, ["?"]), SidecarStatus()),
        (_Response(404), SidecarStatus()),
        (_Response(200), SidecarStatus()),
        (_Response(503), None),
        (httpx.ConnectError("refused"), None),
    ],
)
def test_reading_the_sidecar_answer(monkeypatch, answer, status):
    calls = []

    def fake_get(url, timeout):
        calls.append((url, timeout))
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(plus_sidecar.httpx, "get", fake_get)
    assert plus_sidecar._fetch(SIDECAR + "/") == status
    assert calls == [(f"{SIDECAR}/api/v1/plus/capabilities", 2.0)]


def test_the_sidecar_answer_is_cached_and_refreshed_in_the_background(monkeypatch):
    plus_sidecar.clear()
    known = SidecarStatus(features=SHARING)
    answers = [None, known, None]
    clock = [1000.0]
    refreshes = []
    monkeypatch.setattr(plus_sidecar, "_fetch", lambda url: answers.pop(0))
    monkeypatch.setattr(plus_sidecar.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(plus_sidecar, "refresh_in_background", refreshes.append)

    assert plus_sidecar.get_status(SIDECAR) is None
    clock[0] += plus_sidecar.RETRY_SECONDS - 1
    assert plus_sidecar.get_status(SIDECAR) is None
    assert refreshes == []
    clock[0] += 2  # a failure is retried after thirty seconds, without waiting
    assert plus_sidecar.get_status(SIDECAR) is None
    assert refreshes == [SIDECAR]
    plus_sidecar._fetch_and_store(SIDECAR)
    clock[0] += plus_sidecar.CACHE_SECONDS - 1
    assert plus_sidecar.get_status(SIDECAR) == known
    assert refreshes == [SIDECAR]
    clock[0] += 2
    assert plus_sidecar.get_status(SIDECAR) == known  # the old answer meanwhile
    assert refreshes == [SIDECAR, SIDECAR]
    plus_sidecar.clear()


def test_an_answer_from_before_a_licence_change_is_not_kept(monkeypatch):
    plus_sidecar.clear()

    def fetch(url):
        plus_sidecar.clear()  # the licence changes while the sidecar answers
        return SidecarStatus()

    monkeypatch.setattr(plus_sidecar, "_fetch", fetch)
    plus_sidecar._fetch_and_store(SIDECAR)
    assert plus_sidecar._cached is None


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
        ({"tier": "Supporter", "signed_license_expires_at": _iso(30)}, PlusExtrasState.ACTIVE, None),
        # Not renewed here any more, though the paid year goes on
        (
            {
                "tier": "supporter",
                "signed_license_expires_at": _iso(-15),
                "subscription_expires_at": _iso(300),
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
        assert (result.state, result.reason) == (PlusExtrasState.EXPIRED, "invalid_license")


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
