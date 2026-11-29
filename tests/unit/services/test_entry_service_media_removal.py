"""
Removing an image from an existing entry must delete its media on save.

`delete_orphaned_media_for_delta` diffs the *stored* delta against the new one.
Entries saved before create-time normalization (and imports) still store the
hydrated signed URL, while the new delta is normalized to a bare media id, so
the diff must compare media identities, not raw strings. Otherwise the removed
image's MomentMedia row survives and reappears in the reader after saving.
"""
import uuid
from unittest.mock import patch

import pytest
from sqlmodel import Session, create_engine, select

from app.models.base import BaseModel
from app.models.enums import MediaType, UploadStatus
from app.models.journal import Journal
from app.models.moment import Moment, MomentMedia
from app.models.user import User
from app.schemas.entry import EntryCreate, EntryUpdate, QuillDelta
from app.services.entry_service import EntryService


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:")
    BaseModel.metadata.create_all(engine)
    return Session(engine)


def _fixtures(session: Session):
    user = User(email=f"t_{uuid.uuid4().hex[:8]}@example.com", password="x", name="T")
    session.add(user)
    session.commit()
    session.refresh(user)
    journal = Journal(user_id=user.id, title="J")
    moment = Moment(user_id=user.id)
    session.add_all([journal, moment])
    session.commit()
    session.refresh(journal)
    session.refresh(moment)
    media = MomentMedia(
        moment_id=moment.id,
        media_type=MediaType.IMAGE,
        file_path=f"user/{user.id}/images/photo.jpg",
        original_filename="photo.jpg",
        file_size=1024,
        mime_type="image/jpeg",
        upload_status=UploadStatus.COMPLETED,
    )
    session.add(media)
    session.commit()
    session.refresh(media)
    return user, journal, moment, media


def _delta(source: str | None) -> QuillDelta:
    ops = [{"insert": "before\n"}]
    if source:
        ops.append({"insert": {"image": source}})
    ops.append({"insert": "\n"})
    return QuillDelta(ops=ops)


@pytest.mark.parametrize("stored_form", ["id", "signed_url"])
def test_removing_image_deletes_its_media(stored_form):
    session = _session()
    user, journal, moment, media = _fixtures(session)
    service = EntryService(session)
    entry = service.create_entry(
        user.id,
        EntryCreate(
            title="t", journal_id=journal.id, moment_id=moment.id,
            content_delta=_delta(str(media.id)),
        ),
    )
    if stored_form == "signed_url":
        # Legacy shape: the hydrated URL was persisted verbatim.
        entry.content_delta = _delta(
            f"/api/v1/media/{media.id}/signed?uid={user.id}&exp=1787786388&sig=x"
        ).model_dump()
        session.add(entry)
        session.commit()

    with patch("app.services.media_service.MediaService.delete_media_files_post_commit"):
        service.update_entry(entry.id, user.id, EntryUpdate(content_delta=_delta(None)))

    remaining = session.exec(
        select(MomentMedia).where(MomentMedia.moment_id == moment.id)
    ).all()
    assert remaining == []


def test_kept_image_is_not_deleted():
    session = _session()
    user, journal, moment, media = _fixtures(session)
    service = EntryService(session)
    entry = service.create_entry(
        user.id,
        EntryCreate(
            title="t", journal_id=journal.id, moment_id=moment.id,
            content_delta=_delta(str(media.id)),
        ),
    )
    signed = f"/api/v1/media/{media.id}/signed?uid={user.id}&exp=1787786388&sig=x"
    with patch("app.services.media_service.MediaService.delete_media_files_post_commit"):
        service.update_entry(entry.id, user.id, EntryUpdate(content_delta=_delta(signed)))
    assert len(session.exec(select(MomentMedia)).all()) == 1
