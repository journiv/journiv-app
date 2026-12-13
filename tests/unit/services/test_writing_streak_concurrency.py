"""Streak updates that overlap must not overwrite each other."""
import threading
import uuid
from datetime import date, timedelta

import pytest
from sqlmodel import Session, create_engine, select

from app.models.analytics import WritingStreak
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.journal import Journal
from app.models.moment import Moment
from app.models.user import User
from app.services.analytics_service import AnalyticsService

DAY = date(2026, 12, 1)


@pytest.fixture
def engine(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'test.db'}", connect_args={"timeout": 20})
    BaseModel.metadata.create_all(engine)
    yield engine
    engine.dispose()


@pytest.fixture
def user_id(engine):
    with Session(engine) as session:
        user = User(email=f"{uuid.uuid4().hex}@example.com", password="x", name="U")
        session.add(user)
        session.commit()
        session.add(Journal(user_id=user.id, title="J"))
        session.commit()
        return user.id


def _add_entry(engine, user_id, offset):
    day = DAY + timedelta(days=offset)
    with Session(engine) as session:
        journal = session.exec(select(Journal).where(Journal.user_id == user_id)).one()
        moment = Moment(user_id=user_id, logged_date_tz=day)
        session.add(moment)
        session.commit()
        session.add(
            Entry(
                user_id=user_id,
                journal_id=journal.id,
                moment_id=moment.id,
                content_delta={"ops": [{"insert": "one two\n"}]},
                word_count=2,
                is_draft=False,
            )
        )
        session.commit()
    return day


def _save_entry(engine, user_id, offset):
    day = _add_entry(engine, user_id, offset)
    with Session(engine) as session:
        AnalyticsService(session).update_writing_streak(user_id, day)


def _streak(engine, user_id):
    with Session(engine) as session:
        return session.exec(select(WritingStreak).where(WritingStreak.user_id == user_id)).one()


def _run_during(monkeypatch, method, other):
    """Start `other` in a thread right after `method` has read its data."""
    original = getattr(AnalyticsService, method)
    errors = []
    threads = []

    def run():
        try:
            other()
        except Exception as exc:  # noqa: BLE001 - reported by the test
            errors.append(exc)

    def wrapper(self, *args):
        result = original(self, *args)
        if not threads:
            thread = threading.Thread(target=run)
            threads.append(thread)
            thread.start()
            # Long enough to finish if nothing makes it wait for us
            thread.join(timeout=1)
        return result

    monkeypatch.setattr(AnalyticsService, method, wrapper)

    def finish():
        threads[0].join(timeout=30)
        assert not threads[0].is_alive()
        assert errors == []

    return finish


def test_entry_saved_during_a_recalculation_is_kept(engine, user_id, monkeypatch):
    for offset in range(4):
        _save_entry(engine, user_id, offset)
    finish = _run_during(
        monkeypatch, "_recalculate_streak_metadata", lambda: _save_entry(engine, user_id, 4)
    )

    with Session(engine) as session:
        AnalyticsService(session).recalculate_writing_streak_stats(user_id)
    finish()

    streak = _streak(engine, user_id)
    assert (streak.current_streak, streak.longest_streak) == (5, 5)
    assert streak.last_entry_date == DAY + timedelta(days=4)
    assert (streak.total_entries, streak.total_words) == (5, 10)


def test_edit_during_a_recalculation_is_counted(engine, user_id, monkeypatch):
    _save_entry(engine, user_id, 0)

    def edit():
        with Session(engine) as session:
            entry = session.exec(select(Entry)).one()
            entry.word_count = 50
            session.add(entry)
            session.commit()
            AnalyticsService(session).refresh_entry_totals(user_id)

    finish = _run_during(monkeypatch, "_recalculate_streak_metadata", edit)

    with Session(engine) as session:
        AnalyticsService(session).recalculate_writing_streak_stats(user_id)
    finish()

    assert _streak(engine, user_id).total_words == 50


def test_two_first_entries_at_once_create_one_streak(engine, user_id, monkeypatch):
    finish = _run_during(
        monkeypatch, "_lock_writing_streak", lambda: _save_entry(engine, user_id, 0)
    )

    _save_entry(engine, user_id, 1)
    finish()

    streak = _streak(engine, user_id)
    assert (streak.current_streak, streak.total_entries) == (2, 2)


def test_a_streak_created_after_the_lock_attempt_is_not_returned(engine, user_id):
    """Postgres can show the new row to the read even though nothing was locked."""
    with Session(engine) as session:
        execute = session.execute

        def create_after_update(statement, *args, **kwargs):
            result = execute(statement, *args, **kwargs)
            session.add(WritingStreak(user_id=user_id))
            session.flush()
            return result

        session.execute = create_after_update

        assert AnalyticsService(session)._lock_writing_streak(user_id) is None
