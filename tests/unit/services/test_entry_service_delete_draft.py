"""Deleting a draft must never delete an entry that has been published."""
import os
import threading
import uuid

import pytest
from sqlmodel import Session, create_engine, select

from app.core.exceptions import EntryNotDraftError, EntryNotFoundError
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.journal import Journal
from app.models.moment import Moment
from app.models.user import User
from app.schemas.entry import EntryUpdate
from app.services.entry_service import EntryService


@pytest.fixture
def engine(tmp_path):
    # Set TEST_DATABASE_URL to an empty PostgreSQL database to run these there
    url = os.environ.get("TEST_DATABASE_URL")
    if url:
        engine = create_engine(url)
    else:
        engine = create_engine(
            f"sqlite:///{tmp_path / 'test.db'}", connect_args={"timeout": 20}
        )
    BaseModel.metadata.create_all(engine)
    yield engine
    engine.dispose()


def _make_entry(engine, *, is_draft: bool):
    with Session(engine) as session:
        user = User(email=f"{uuid.uuid4().hex}@example.com", password="x", name="U")
        session.add(user)
        session.commit()
        journal = Journal(user_id=user.id, title="J")
        moment = Moment(user_id=user.id)
        session.add(journal)
        session.add(moment)
        session.commit()
        entry = Entry(
            user_id=user.id,
            journal_id=journal.id,
            moment_id=moment.id,
            content_delta={"ops": [{"insert": "words\n"}]},
            is_draft=is_draft,
        )
        session.add(entry)
        session.commit()
        return user.id, entry.id


def _find(engine, entry_id):
    with Session(engine) as session:
        return session.exec(select(Entry).where(Entry.id == entry_id)).first()


def test_a_draft_is_deleted(engine):
    user_id, entry_id = _make_entry(engine, is_draft=True)
    with Session(engine) as session:
        assert EntryService(session).delete_entry(entry_id, user_id, draft_only=True)
    assert _find(engine, entry_id) is None


def test_a_published_entry_is_refused(engine):
    user_id, entry_id = _make_entry(engine, is_draft=False)
    with Session(engine) as session:
        with pytest.raises(EntryNotDraftError):
            EntryService(session).delete_entry(entry_id, user_id, draft_only=True)
    assert _find(engine, entry_id) is not None


def test_a_published_entry_is_still_deleted_without_the_flag(engine):
    user_id, entry_id = _make_entry(engine, is_draft=False)
    with Session(engine) as session:
        EntryService(session).delete_entry(entry_id, user_id)
    assert _find(engine, entry_id) is None


def test_missing_and_other_users_drafts_are_not_found(engine):
    user_id, entry_id = _make_entry(engine, is_draft=True)
    other_user, _ = _make_entry(engine, is_draft=True)
    with Session(engine) as session:
        service = EntryService(session)
        with pytest.raises(EntryNotFoundError):
            service.delete_entry(uuid.uuid4(), user_id, draft_only=True)
        with pytest.raises(EntryNotFoundError):
            service.delete_entry(entry_id, other_user, draft_only=True)
    assert _find(engine, entry_id) is not None


def test_publishing_while_the_delete_waits_keeps_the_entry(engine):
    """The delete starts while another request is about to commit the publish."""
    user_id, entry_id = _make_entry(engine, is_draft=True)
    outcome = []

    def delete():
        with Session(engine) as session:
            try:
                EntryService(session).delete_entry(entry_id, user_id, draft_only=True)
                outcome.append("deleted")
            except Exception as exc:  # noqa: BLE001 - reported by the test
                outcome.append(exc)

    with Session(engine) as session:
        entry = session.exec(select(Entry).where(Entry.id == entry_id)).one()
        entry.is_draft = False
        session.add(entry)
        session.flush()
        thread = threading.Thread(target=delete)
        thread.start()
        thread.join(timeout=1)
        assert thread.is_alive(), "the delete did not wait for the publish"
        session.commit()
    thread.join(timeout=30)

    assert len(outcome) == 1
    assert isinstance(outcome[0], EntryNotDraftError)
    kept = _find(engine, entry_id)
    assert kept is not None and kept.is_draft is False


def test_publishing_after_the_delete_took_its_lock_waits(engine, monkeypatch):
    """Nothing can publish the entry between the check and the delete."""
    user_id, entry_id = _make_entry(engine, is_draft=True)
    published = []
    threads = []
    original = EntryService._lock_draft

    def publish():
        with Session(engine) as session:
            try:
                EntryService(session).update_entry(
                    entry_id, user_id, EntryUpdate(is_draft=False)
                )
                published.append(True)
            except Exception:  # noqa: BLE001 - the entry is gone by then
                published.append(False)

    def lock_then_publish(self, *args):
        original(self, *args)
        thread = threading.Thread(target=publish)
        threads.append(thread)
        thread.start()
        thread.join(timeout=1)
        assert thread.is_alive(), "the publish did not wait for the delete"

    monkeypatch.setattr(EntryService, "_lock_draft", lock_then_publish)
    with Session(engine) as session:
        EntryService(session).delete_entry(entry_id, user_id, draft_only=True)
    threads[0].join(timeout=30)

    assert published == [False]
    assert _find(engine, entry_id) is None
