"""Imported entries must count towards the writing streak."""

import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlmodel import Session, SQLModel, create_engine

from app.models.user import User
from app.services.analytics_service import AnalyticsService
from app.services.import_service import ImportService

FIRST_DAY = date(2026, 3, 1)


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


@pytest.fixture
def user_id(db) -> uuid.UUID:
    user = User(email="streak@example.com", password="hashed", name="Streak")
    db.add(user)
    db.commit()
    return user.id


def _import(db, user_id, days):
    now = datetime.now(timezone.utc).isoformat()
    moments = []
    for day in days:
        logged = datetime(day.year, day.month, day.day, 12, tzinfo=timezone.utc).isoformat()
        moments.append(
            {
                "logged_at_utc": logged,
                "logged_date_tz": day.isoformat(),
                "created_at": now,
                "updated_at": now,
                "external_id": f"moment-{day}",
                "entry": {
                    "content_delta": {"ops": [{"insert": "two words\n"}]},
                    "content_plain_text": "two words",
                    "word_count": 2,
                    "journal_external_id": "journal",
                    "created_at": now,
                    "updated_at": now,
                    "external_id": f"entry-{day}",
                },
            }
        )
    return ImportService(db).import_journiv_data(
        user_id,
        {
            "export_version": "1.5",
            "export_date": now,
            "app_version": "test",
            "user_email": "streak@example.com",
            "journals": [
                {"title": "Journal", "created_at": now, "updated_at": now, "external_id": "journal"}
            ],
            "moments": moments,
        },
    )


def _days(*offsets):
    return [FIRST_DAY + timedelta(days=offset) for offset in offsets]


def test_import_into_a_new_account_sets_the_streak(db, user_id):
    summary = _import(db, user_id, _days(0, 1, 2, 3))

    assert summary.entries_created == 4
    streak = AnalyticsService(db).get_writing_streak(user_id)
    assert streak is not None
    assert (streak.current_streak, streak.longest_streak) == (4, 4)
    assert streak.streak_start_date == FIRST_DAY
    assert streak.last_entry_date == FIRST_DAY + timedelta(days=3)
    assert (streak.total_entries, streak.total_words) == (4, 8)


def test_writing_the_day_after_an_import_continues_the_streak(db, user_id):
    _import(db, user_id, _days(0, 1, 2, 3))

    streak = AnalyticsService(db).update_writing_streak(user_id, FIRST_DAY + timedelta(days=4))

    assert streak.current_streak == 5


def test_import_updates_an_existing_streak(db, user_id):
    _import(db, user_id, _days(5))
    _import(db, user_id, _days(0, 1, 2, 4))

    streak = AnalyticsService(db).get_writing_streak(user_id)
    assert (streak.current_streak, streak.longest_streak) == (2, 3)


def test_failed_streak_update_does_not_fail_the_import(db, user_id, monkeypatch):
    def fail(*_args):
        raise RuntimeError("streak error")

    monkeypatch.setattr(AnalyticsService, "recalculate_writing_streak_stats", fail)

    summary = _import(db, user_id, _days(0))

    assert summary.entries_created == 1
    assert any("writing streak" in warning for warning in summary.warnings)
