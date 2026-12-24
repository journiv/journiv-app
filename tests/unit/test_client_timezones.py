"""Timezone names from browsers and imports: old names work, and an unknown one
never stops an entry from being saved (journiv/journiv-app#839)."""
import zoneinfo
from datetime import date, datetime, timezone

import pytest
from sqlmodel import Session, SQLModel, create_engine

from app.core.time_utils import (
    end_of_local_day,
    local_date_for_user,
    normalize_timezone,
    start_of_local_day,
    to_local,
    to_utc,
)
from app.models.user import User, UserSettings
from app.schemas.moment import MomentCreate, MomentUpdate
from app.services.moment_service import MomentService

# 20:00 UTC on the 1st is already the 2nd in India (01:30).
EVENING = datetime(2026, 1, 1, 20, 0, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def only_bundled_timezones():
    """Use only the timezones Journiv ships. The Docker image has no old names
    of its own, but a developer's computer may."""
    before = zoneinfo.TZPATH
    zoneinfo.reset_tzpath(to=[])
    zoneinfo.ZoneInfo.clear_cache()
    yield
    zoneinfo.reset_tzpath(to=before)
    zoneinfo.ZoneInfo.clear_cache()


@pytest.fixture
def service():
    engine = create_engine("sqlite:///:memory:")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        user = User(email="tz@example.com", password="x" * 12, name="Tz")
        session.add(user)
        session.flush()
        session.add(UserSettings(user_id=user.id, time_zone="Asia/Kolkata"))
        session.commit()
        yield MomentService(session), user.id


@pytest.mark.parametrize(
    "name",
    ["Asia/Calcutta", "US/Eastern", "Europe/Kiev", "America/Indianapolis", "America/Buenos_Aires"],
)
def test_old_names_are_known(name):
    assert normalize_timezone(name) == name


def test_an_old_name_gives_the_same_day_as_the_new_one():
    assert local_date_for_user(EVENING, "Asia/Calcutta") == date(2026, 1, 2)
    assert to_local(EVENING, "Asia/Calcutta") == to_local(EVENING, "Asia/Kolkata")


@pytest.mark.parametrize("name", ["Mars/Olympus", "America", "../etc/passwd", "/etc/passwd", "a\0b", "é"])
def test_unknown_names_count_as_utc(name):
    day = date(2026, 1, 1)
    assert local_date_for_user(EVENING, name) == day
    assert to_utc(datetime(2026, 1, 1, 9), name) == datetime(2026, 1, 1, 9, tzinfo=timezone.utc)
    assert start_of_local_day(day, name) == start_of_local_day(day, "UTC")
    assert end_of_local_day(day, name) == end_of_local_day(day, "UTC")


@pytest.mark.parametrize(
    ("sent", "saved"),
    [
        ("Asia/Calcutta", "Asia/Calcutta"),
        ("+05:30", "+05:30"),
        # Unknown or missing: the timezone in the user's settings
        ("Mars/Olympus", "Asia/Kolkata"),
        (None, "Asia/Kolkata"),
    ],
)
def test_a_new_moment_is_saved_whatever_the_client_calls_its_timezone(service, sent, saved):
    moments, user_id = service
    moment = moments.create_moment(
        user_id, MomentCreate(logged_at_utc=EVENING, logged_timezone=sent, note="Hello")
    )
    assert (moment.logged_timezone, moment.logged_date_tz) == (saved, date(2026, 1, 2))


def test_an_unknown_name_leaves_an_edited_moment_in_its_timezone(service):
    moments, user_id = service
    moment = moments.create_moment(
        user_id, MomentCreate(logged_at_utc=EVENING, logged_timezone="America/New_York", note="Hi")
    )
    for sent, saved in (
        ("Mars/Olympus", "America/New_York"),
        ("US/Pacific", "US/Pacific"),
        # Blank clears it
        ("  ", "UTC"),
    ):
        edited = moments.update_moment(moment.id, user_id, MomentUpdate(logged_timezone=sent))
        assert edited.logged_timezone == saved
