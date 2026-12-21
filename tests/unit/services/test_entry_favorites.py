"""Unit tests for entry-level favorite/star functionality."""

import uuid
from datetime import date

import pytest
from sqlmodel import Session, create_engine

from app.core.exceptions import EntryNotFoundError
from app.core.time_utils import utc_now
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.journal import Journal
from app.models.moment import Moment
from app.models.user import User
from app.schemas.entry import EntryCreate, EntryPreviewResponse, EntryResponse, EntryUpdate
from app.services.entry_service import EntryService
from app.services.moment_service import MomentService


def _setup_session() -> Session:
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    BaseModel.metadata.create_all(engine)
    return Session(engine)


def _create_user(session: Session, label: str = "fav") -> User:
    user = User(
        email=f"{label}_{uuid.uuid4().hex[:8]}@example.com",
        password="hashed_password",
        name="Example Writer",
    )
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def _create_journal(
    session: Session,
    user_id: uuid.UUID,
    title: str = "Daily Notes",
    *,
    is_favorite: bool = False,
) -> Journal:
    journal = Journal(user_id=user_id, title=title, is_favorite=is_favorite)
    session.add(journal)
    session.commit()
    session.refresh(journal)
    return journal


def _create_moment(
    session: Session,
    user_id: uuid.UUID,
    *,
    note: str | None = None,
) -> Moment:
    now = utc_now()
    moment = Moment(
        user_id=user_id,
        logged_at_utc=now,
        logged_date_tz=date.today(),
        logged_timezone="UTC",
        note=note,
    )
    session.add(moment)
    session.commit()
    session.refresh(moment)
    return moment


def _create_entry(
    session: Session,
    user_id: uuid.UUID,
    journal_id: uuid.UUID,
    moment_id: uuid.UUID,
    title: str,
    *,
    is_draft: bool = False,
) -> Entry:
    return EntryService(session).create_entry(
        user_id,
        EntryCreate(
            journal_id=journal_id,
            moment_id=moment_id,
            title=title,
            content_delta={"ops": [{"insert": f"{title} body\n"}]},
        ),
        is_draft=is_draft,
    )


def test_entry_is_favorite_defaults_false_and_serializes():
    session = _setup_session()
    user = _create_user(session)
    journal = _create_journal(session, user.id, is_favorite=True)
    moment = _create_moment(session, user.id)
    entry = _create_entry(session, user.id, journal.id, moment.id, "Morning page")

    # Entry favorite is independent from Journal.is_favorite.
    assert journal.is_favorite is True
    assert entry.is_favorite is False
    assert EntryResponse.model_validate(entry, from_attributes=True).is_favorite is False
    assert EntryPreviewResponse.model_validate(entry, from_attributes=True).is_favorite is False


def test_toggle_favorite_persists_and_enforces_ownership():
    session = _setup_session()
    owner = _create_user(session, "owner")
    other = _create_user(session, "other")
    journal = _create_journal(session, owner.id)
    moment = _create_moment(session, owner.id)
    entry = _create_entry(session, owner.id, journal.id, moment.id, "Keep this")
    service = EntryService(session)

    with pytest.raises(EntryNotFoundError):
        service.toggle_favorite(entry.id, other.id)

    starred = service.toggle_favorite(entry.id, owner.id)
    assert starred.is_favorite is True

    reloaded = service.get_entry_by_id(entry.id, owner.id)
    assert reloaded is not None and reloaded.is_favorite is True

    # Unfavorite preserves the entry and parent moment.
    unstarred = service.toggle_favorite(entry.id, owner.id)
    assert unstarred.is_favorite is False
    assert service.get_entry_by_id(entry.id, owner.id) is not None
    assert session.get(Moment, moment.id) is not None


def test_update_entry_sets_is_favorite_explicitly():
    session = _setup_session()
    user = _create_user(session)
    journal = _create_journal(session, user.id)
    moment = _create_moment(session, user.id)
    entry = _create_entry(session, user.id, journal.id, moment.id, "Explicit update")
    service = EntryService(session)

    updated = service.update_entry(entry.id, user.id, EntryUpdate(is_favorite=True))
    assert updated.is_favorite is True

    # Updating another field without is_favorite leaves it untouched.
    renamed = service.update_entry(entry.id, user.id, EntryUpdate(title="Renamed"))
    assert renamed.is_favorite is True
    assert renamed.title == "Renamed"

    cleared = service.update_entry(entry.id, user.id, EntryUpdate(is_favorite=False))
    assert cleared.is_favorite is False


def test_favorites_only_filters_entries_and_moments():
    session = _setup_session()
    user = _create_user(session)
    other = _create_user(session, "other")
    journal = _create_journal(session, user.id)
    other_journal = _create_journal(session, other.id)

    fav_moment = _create_moment(session, user.id)
    fav_entry = _create_entry(session, user.id, journal.id, fav_moment.id, "Starred memory")
    EntryService(session).toggle_favorite(fav_entry.id, user.id)

    regular_moment = _create_moment(session, user.id)
    _create_entry(session, user.id, journal.id, regular_moment.id, "Regular memory")

    entryless_moment = _create_moment(session, user.id, note="Quick note")

    draft_moment = _create_moment(session, user.id)
    draft_entry = _create_entry(
        session,
        user.id,
        journal.id,
        draft_moment.id,
        "Starred draft",
        is_draft=True,
    )
    EntryService(session).toggle_favorite(draft_entry.id, user.id)

    other_moment = _create_moment(session, other.id)
    other_entry = _create_entry(session, other.id, other_journal.id, other_moment.id, "Other user star")
    EntryService(session).toggle_favorite(other_entry.id, other.id)

    entries = EntryService(session).get_user_entries(user.id, favorites_only=True)
    assert [e.id for e in entries] == [fav_entry.id]

    moments, _, _ = MomentService(session).get_moments(user.id, favorites_only=True)
    assert [m.id for m in moments] == [fav_moment.id]
    assert entryless_moment.id not in [m.id for m in moments]

    # Including drafts also surfaces the favorited draft.
    moments_with_drafts, _, _ = MomentService(session).get_moments(
        user.id,
        favorites_only=True,
        include_drafts=True,
    )
    assert {m.id for m in moments_with_drafts} == {fav_moment.id, draft_moment.id}

    # Unfavoriting removes it from favorites list without deleting the entry.
    EntryService(session).toggle_favorite(fav_entry.id, user.id)
    remaining, _, _ = MomentService(session).get_moments(user.id, favorites_only=True)
    assert remaining == []
    assert EntryService(session).get_entry_by_id(fav_entry.id, user.id) is not None
