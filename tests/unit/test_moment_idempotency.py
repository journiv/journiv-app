"""Idempotency-Key on POST /moments, and the instance contract the app reads.

The moment tests run on SQLite, and also on PostgreSQL when
JOURNIV_TEST_POSTGRES_URL points at an empty database you can write to.
"""

import os
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, func, text
from sqlalchemy.exc import OperationalError
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.config import settings
from app.core.database import get_session
from app.core.security import create_access_token
from app.main import app
from app.models.analytics import WritingStreak
from app.models.entry import Entry
from app.models.journal import Journal
from app.models.moment import Moment
from app.models.user import User
from app.services.entry_service import EntryService
from app.services.journal_service import JournalService

POSTGRES_URL = os.getenv("JOURNIV_TEST_POSTGRES_URL")


@pytest.fixture(
    params=[
        "sqlite",
        pytest.param(
            "postgresql",
            marks=pytest.mark.skipif(
                not POSTGRES_URL, reason="JOURNIV_TEST_POSTGRES_URL not set"
            ),
        ),
    ]
)
def engine(request, tmp_path):
    if request.param == "sqlite":
        engine = create_engine(
            f"sqlite:///{tmp_path / 'moments.db'}",
            connect_args={"check_same_thread": False, "timeout": 30},
        )
    else:
        engine = create_engine(str(POSTGRES_URL))
        SQLModel.metadata.drop_all(engine)
    SQLModel.metadata.create_all(engine)
    yield engine
    if request.param != "sqlite":
        SQLModel.metadata.drop_all(engine)
    engine.dispose()


@pytest.fixture
def client(engine):
    def _override_session():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = _override_session
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_session, None)


def _user(engine, email: str) -> tuple[uuid.UUID, uuid.UUID, str]:
    with Session(engine) as session:
        user = User(email=email, name="Person", password="unused")
        session.add(user)
        session.flush()
        journal = Journal(title="Daily", user_id=user.id)
        session.add(journal)
        session.commit()
        return user.id, journal.id, create_access_token({"sub": str(user.id)})


def _post(client: TestClient, token: str, journal_id, key: str | None, title="Hello"):
    headers = {"Authorization": f"Bearer {token}"}
    if key is not None:
        headers["Idempotency-Key"] = key
    return client.post(
        "/api/v1/moments",
        json={
            "entry": {
                "journal_id": str(journal_id),
                "title": title,
                "content_delta": {"ops": [{"insert": "Written offline\n"}]},
            }
        },
        headers=headers,
    )


def _counts(engine, user_id) -> tuple[int, int]:
    with Session(engine) as session:
        moments = session.exec(
            select(func.count()).select_from(Moment).where(Moment.user_id == user_id)
        ).one()
        entries = session.exec(
            select(func.count()).select_from(Entry).where(Entry.user_id == user_id)
        ).one()
        return moments, entries


def test_a_retry_with_the_same_key_returns_the_first_moment(client, engine):
    user_id, journal_id, token = _user(engine, "a@example.com")
    key = str(uuid.uuid4())

    first = _post(client, token, journal_id, key)
    retry = _post(client, token, journal_id, key, title="Changed on retry")

    assert first.status_code == 200, first.text
    assert retry.status_code == 200, retry.text
    assert "idempotent-replayed" not in first.headers
    assert retry.headers["idempotent-replayed"] == "true"
    assert retry.json()["id"] == first.json()["id"]
    assert retry.json()["entry"]["title"] == "Hello"
    assert _counts(engine, user_id) == (1, 1)


def test_a_retry_restores_counts_the_first_request_missed(
    client, engine, monkeypatch
):
    """Counts and streak are updated after the commit, so they can be lost."""
    user_id, journal_id, token = _user(engine, "missed@example.com")
    key = str(uuid.uuid4())

    def stats():
        with Session(engine) as session:
            streak = session.exec(
                select(WritingStreak).where(WritingStreak.user_id == user_id)
            ).first()
            return (
                session.get(Journal, journal_id).entry_count,
                (streak.current_streak, streak.total_entries) if streak else None,
            )

    with monkeypatch.context() as patch:
        patch.setattr(EntryService, "_run_entry_side_effects", lambda *a, **k: None)
        assert _post(client, token, journal_id, key).status_code == 200
    assert stats() == (0, None)

    for _ in range(2):
        retry = _post(client, token, journal_id, key)
        assert retry.headers["idempotent-replayed"] == "true"
        assert stats() == (1, (1, 1))

    # Rebuilt from the entries, not adjusted from what is stored
    with Session(engine) as session:
        streak = session.exec(
            select(WritingStreak).where(WritingStreak.user_id == user_id)
        ).one()
        streak.current_streak = streak.longest_streak = 5
        session.commit()
    _post(client, token, journal_id, key)
    assert stats() == (1, (1, 1))


def test_a_replay_succeeds_when_the_recount_fails(client, engine, monkeypatch):
    """The Moment is saved, so a retry must not report a failure."""
    user_id, journal_id, token = _user(engine, "failing@example.com")
    key = str(uuid.uuid4())
    first = _post(client, token, journal_id, key)

    def fail(self, *_):
        self.session.execute(text("SELECT * FROM no_such_table"))

    monkeypatch.setattr(JournalService, "recalculate_journal_entry_count", fail)
    retry = _post(client, token, journal_id, key)

    assert retry.status_code == 200, retry.text
    assert retry.json()["id"] == first.json()["id"]


def test_a_recount_rolls_back_when_the_lock_fails(client, engine):
    """Or the caller, which only logs the error, is left with a dead session."""
    user_id, journal_id, _ = _user(engine, "lock@example.com")

    def fail(_conn, _cursor, statement, *_):
        if statement.startswith("UPDATE journal"):
            raise OperationalError(statement, {}, Exception("lock timeout"))

    with Session(engine) as session:
        event.listen(engine, "before_cursor_execute", fail)
        try:
            with pytest.raises(OperationalError):
                JournalService(session).recalculate_journal_entry_count(
                    journal_id, user_id
                )
        finally:
            event.remove(engine, "before_cursor_execute", fail)
        assert not session.in_transaction()


def test_a_recount_waits_for_a_concurrent_one(client, engine):
    """Counting before the lock would store a count without the new entry."""
    user_id, journal_id, token = _user(engine, "recount@example.com")
    assert _post(client, token, journal_id, None).status_code == 200
    with Session(engine) as session:
        # As after an interrupted create, which is when a replay repairs it
        session.get(Journal, journal_id).entry_count = 0
        session.commit()

    reached = threading.Event()

    def on_update(_conn, _cursor, statement, *_):
        if statement.startswith("UPDATE journal"):
            reached.set()

    def recount():
        with Session(engine) as session:
            JournalService(session).recalculate_journal_entry_count(journal_id, user_id)

    with Session(engine) as other, ThreadPoolExecutor(1) as pool:
        journal = other.get(Journal, journal_id)
        journal.entry_count = 2
        moment = Moment(
            user_id=user_id,
            logged_at_utc=datetime.now(timezone.utc),
            logged_date_tz=date(2026, 1, 1),
            logged_timezone="UTC",
        )
        other.add(moment)
        other.flush()
        other.add(
            Entry(
                user_id=user_id,
                journal_id=journal_id,
                moment_id=moment.id,
                title="Second",
                is_draft=False,
            )
        )
        other.flush()
        # Commit once the recount writes to the journal. Without the lock that
        # is after it counted, so its count is already out of date.
        event.listen(engine, "before_cursor_execute", on_update)
        try:
            waiting = pool.submit(recount)
            assert reached.wait(timeout=20)
            other.commit()
            waiting.result(timeout=20)
        finally:
            event.remove(engine, "before_cursor_execute", on_update)

    with Session(engine) as session:
        assert session.get(Journal, journal_id).entry_count == 2


def test_without_a_key_every_request_creates(client, engine):
    user_id, journal_id, token = _user(engine, "b@example.com")

    _post(client, token, journal_id, None)
    _post(client, token, journal_id, None)

    assert _counts(engine, user_id) == (2, 2)


def test_keys_belong_to_one_user(client, engine):
    first_user, first_journal, first_token = _user(engine, "c@example.com")
    second_user, second_journal, second_token = _user(engine, "d@example.com")

    one = _post(client, first_token, first_journal, "shared-key")
    two = _post(client, second_token, second_journal, "shared-key")

    assert one.json()["id"] != two.json()["id"]
    assert _counts(engine, first_user) == (1, 1)
    assert _counts(engine, second_user) == (1, 1)


def test_concurrent_requests_with_one_key_create_one_moment(client, engine, monkeypatch):
    from app.services import moment_service

    errors: list[object] = []
    monkeypatch.setattr(moment_service, "log_error", lambda exc, **_: errors.append(exc))
    user_id, journal_id, token = _user(engine, "e@example.com")
    key = f"health:{uuid.uuid4()}"
    workers = 4
    barrier = threading.Barrier(workers)

    def _attempt():
        barrier.wait()
        return _post(client, token, journal_id, key)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        responses = list(pool.map(lambda _: _attempt(), range(workers)))

    assert [r.status_code for r in responses] == [200] * workers
    assert len({r.json()["id"] for r in responses}) == 1
    assert _counts(engine, user_id) == (1, 1)
    assert errors == []  # losing the race is expected, not an error


def test_a_failed_create_does_not_use_up_the_key(client, engine):
    user_id, journal_id, token = _user(engine, "f@example.com")
    key = str(uuid.uuid4())

    failed = _post(client, token, uuid.uuid4(), key)  # a journal that doesn't exist
    created = _post(client, token, journal_id, key)

    assert failed.status_code >= 400
    assert created.status_code == 200
    assert "idempotent-replayed" not in created.headers
    assert _counts(engine, user_id) == (1, 1)


@pytest.mark.parametrize("key", ["", "x" * 129, "has space", "new\nline"])
def test_malformed_keys_are_rejected(client, engine, key):
    _, journal_id, token = _user(engine, "g@example.com")

    assert _post(client, token, journal_id, key).status_code == 422


# --- /instance/config --------------------------------------------------------


def test_instance_config_lists_version_and_capabilities(client, engine):
    body = client.get("/api/v1/instance/config").json()

    assert body["server_version"] == settings.app_version
    for capability in (
        "mobile_auth_v1",
        "mobile_oidc_v1",
        "mobile_cors_v1",
        "idempotent_writes_v1",
    ):
        assert capability in body["capabilities"]


@pytest.mark.parametrize(
    ("enabled", "redirect_uri", "expected"),
    [
        (False, "https://journal.example.com/api/v1/auth/oidc/callback", None),
        (
            True,
            "https://journal.example.com/api/v1/auth/oidc/callback",
            "https://journal.example.com",
        ),
        (
            True,
            "http://192.168.1.20:8000/api/v1/auth/oidc/callback",
            "http://192.168.1.20:8000",
        ),
        (
            True,
            "https://user:secret@journal.example.com:8443/cb",
            "https://journal.example.com:8443",
        ),
        (True, "http://[fd00::1]:8000/cb", "http://[fd00::1]:8000"),
        (True, "https://journal.example.com:abc/cb", None),
        (True, "https://journal.example.com:99999/cb", None),
        (True, "http://[bad/cb", None),
    ],
)
def test_oidc_origin(client, engine, monkeypatch, enabled, redirect_uri, expected):
    monkeypatch.setattr(settings, "oidc_enabled", enabled)
    monkeypatch.setattr(settings, "oidc_redirect_uri", redirect_uri)

    assert client.get("/api/v1/instance/config").json()["oidc_origin"] == expected


def test_the_app_may_send_the_idempotency_key_header():
    response = TestClient(app).options(
        "/api/v1/moments",
        headers={
            "Origin": "capacitor://localhost",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization, content-type, idempotency-key",
        },
    )

    assert response.status_code == 200
