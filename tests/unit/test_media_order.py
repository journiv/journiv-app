"""An entry's media keeps the order it was added in, however it is stored."""
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlmodel import Session, SQLModel, create_engine

from app.models.enums import MediaType, UploadStatus
from app.models.moment import Moment, MomentMedia
from app.models.user import User
from app.services.export_service import ExportService
from app.services.media_service import MediaService


@pytest.fixture
def session():
    engine = create_engine("sqlite:///:memory:")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


def test_media_is_read_in_the_order_it_was_added(session):
    user = User(email="order@example.com", password="x" * 12, name="Order")
    session.add(user)
    session.flush()
    moment = Moment(user_id=user.id, logged_timezone="UTC", media_count=3)
    session.add(moment)
    session.flush()
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    # Stored out of order, as PostgreSQL leaves rows after updating them.
    for position in (2, 0, 1):
        session.add(
            MomentMedia(
                id=uuid.uuid4(),
                moment_id=moment.id,
                media_type=MediaType.IMAGE,
                file_path=f"{user.id}/images/{position}.jpg",
                original_filename=f"{position}.jpg",
                mime_type="image/jpeg",
                file_size=1,
                upload_status=UploadStatus.COMPLETED,
                created_at=start + timedelta(seconds=position),
            )
        )
        session.flush()
    session.commit()
    session.expire_all()
    added = ["0.jpg", "1.jpg", "2.jpg"]

    assert [media.original_filename for media in moment.media] == added

    # What the reader and the editor show.
    shown = MediaService(session).get_signed_moment_media(session, user.id, moment.id)
    assert [media.original_filename for media in shown] == added

    export = ExportService(session)
    prefetch = export._build_moment_prefetch([moment], include_media=True)
    assert [m.original_filename for m in prefetch["media_map"][moment.id]] == added
    dto = export._convert_moment_to_dto(moment, include_media=True)
    assert [m.filename for m in dto.media] == added
