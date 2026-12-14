"""The upgrade repairs streaks that an earlier import left wrong."""
import importlib.util
import uuid
from datetime import date, timedelta
from pathlib import Path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlmodel import Session, create_engine, select

from app.models.analytics import WritingStreak
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.journal import Journal
from app.models.moment import Moment
from app.models.user import User
from app.services.analytics_service import AnalyticsService

MIGRATION = (
    Path(__file__).parents[2]
    / "alembic/versions/b4d6f8a0c2e3_recalculate_writing_streaks.py"
)
DAY = date(2026, 12, 1)
FIELDS = (
    "current_streak",
    "longest_streak",
    "last_entry_date",
    "streak_start_date",
    "total_entries",
    "total_words",
    "average_words_per_entry",
)


@pytest.fixture
def session():
    engine = create_engine("sqlite:///:memory:")
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


def _user(session, offsets=(), drafts=()):
    """A user with one three-word entry for each day offset from DAY."""
    user = User(email=f"{uuid.uuid4().hex}@example.com", password="x", name="U")
    session.add(user)
    session.commit()
    journal = Journal(user_id=user.id, title="J")
    session.add(journal)
    session.commit()
    for offset in (*offsets, *drafts):
        moment = Moment(user_id=user.id, logged_date_tz=DAY + timedelta(days=offset))
        session.add(moment)
        session.commit()
        session.add(
            Entry(
                user_id=user.id,
                journal_id=journal.id,
                moment_id=moment.id,
                content_delta={"ops": [{"insert": "one two three\n"}]},
                word_count=3,
                is_draft=offset in drafts,
            )
        )
        session.commit()
    return user.id


def _add_streak(session, user_id, **values):
    session.add(WritingStreak(user_id=user_id, **values))
    session.commit()


def _upgrade(session):
    spec = importlib.util.spec_from_file_location("migration", MIGRATION)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    with Operations.context(MigrationContext.configure(session.connection())):
        migration.upgrade()
    session.commit()
    session.expire_all()


def _streak(session, user_id):
    rows = session.exec(select(WritingStreak).where(WritingStreak.user_id == user_id)).all()
    assert len(rows) <= 1
    return {field: getattr(rows[0], field) for field in FIELDS} if rows else None


def test_wrong_streak_is_repaired(session):
    user_id = _user(session, offsets=range(5))
    # What beta.27 shows after importing four days and writing on the fifth
    _add_streak(
        session, user_id, current_streak=1, longest_streak=1,
        last_entry_date=DAY + timedelta(days=4), streak_start_date=DAY + timedelta(days=4),
        total_entries=5, total_words=15, average_words_per_entry=3.0,
    )

    _upgrade(session)

    assert _streak(session, user_id) == {
        "current_streak": 5,
        "longest_streak": 5,
        "last_entry_date": DAY + timedelta(days=4),
        "streak_start_date": DAY,
        "total_entries": 5,
        "total_words": 15,
        "average_words_per_entry": 3.0,
    }


def test_missing_streak_is_created(session):
    """Someone who imported and hasn't written since has no streak at all."""
    user_id = _user(session, offsets=range(4))

    _upgrade(session)

    assert _streak(session, user_id)["current_streak"] == 4
    # The app can read and update the new row
    streak = AnalyticsService(session).update_writing_streak(user_id, DAY + timedelta(days=4))
    assert streak.current_streak == 5


@pytest.mark.parametrize(
    "offsets, drafts",
    [
        ((0,), ()),
        ((0, 0, 1, 1), ()),
        ((0, 1, 2, 3, 10, 11), ()),
        ((11, 3, 0, 10, 1, 2), ()),
        ((0, 1), (2, 3)),
        ((0, 2), (1,)),
    ],
)
def test_result_matches_the_app(session, offsets, drafts):
    user_id = _user(session, offsets, drafts)
    _upgrade(session)
    migrated = _streak(session, user_id)

    AnalyticsService(session).recalculate_writing_streak_stats(user_id)

    assert migrated == _streak(session, user_id)


def test_users_do_not_affect_each_other(session):
    first = _user(session, offsets=(0, 1, 2))
    second = _user(session, offsets=(3, 4))

    _upgrade(session)

    assert _streak(session, first)["current_streak"] == 3
    assert _streak(session, second)["current_streak"] == 2


def test_user_with_only_drafts_gets_no_streak(session):
    user_id = _user(session, drafts=(0, 1))
    _upgrade(session)
    assert _streak(session, user_id) is None


def test_streak_without_entries_is_cleared(session):
    user_id = _user(session)
    _add_streak(
        session, user_id, current_streak=2, longest_streak=7, last_entry_date=DAY,
        streak_start_date=DAY, total_entries=2, total_words=6, average_words_per_entry=3.0,
    )

    _upgrade(session)

    assert _streak(session, user_id) == dict.fromkeys(FIELDS, 0) | {
        "last_entry_date": None, "streak_start_date": None,
    }


def test_correct_streak_is_left_alone(session):
    user_id = _user(session, offsets=(0, 1))
    before = AnalyticsService(session).recalculate_writing_streak_stats(user_id).model_dump()

    _upgrade(session)

    after = session.exec(select(WritingStreak)).one().model_dump()
    assert after == before


def test_empty_database(session):
    _upgrade(session)
    assert session.exec(select(WritingStreak)).all() == []
