"""People's photos open only through a signed link."""

import uuid
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine
from starlette.routing import Mount
from starlette.staticfiles import StaticFiles

from app.core import database as database_module
from app.core import media_signing
from app.core.config import settings
from app.main import app
from app.models.base import BaseModel
from app.models.user import User
from app.schemas.person import PersonCreate
from app.services.person_service import PersonService

PHOTO = b"photo bytes"


@pytest.fixture
def session(tmp_path, monkeypatch):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(database_module, "engine", engine)
    monkeypatch.setattr(settings, "media_root", str(tmp_path))
    with Session(engine) as session:
        yield session


@pytest.fixture
def client():
    return TestClient(app)


def _user(session: Session) -> User:
    user = User(email=f"{uuid.uuid4().hex}@example.com", password="hashed", name="Walt")
    session.add(user)
    session.commit()
    return user


def _person_with_photo(session: Session, user: User, name: str = "Ada", extension: str = ".jpg"):
    service = PersonService(session)
    created = service.create_person(user.id, PersonCreate(name=name))
    person = service._get_owned_person(user.id, created.id)
    person.profile_image_path = PersonService._write_profile_image(
        user_id=user.id, person_id=person.id, image_bytes=PHOTO, extension=extension
    )
    session.add(person)
    session.commit()
    return person


def _url(person) -> str:
    url = PersonService.build_profile_image_url(person)
    assert url
    return url


@pytest.mark.parametrize(
    ("extension", "content_type"),
    [(".jpg", "image/jpeg"), (".png", "image/png"), (".webp", "image/webp"), (".heic", "image/heic")],
)
def test_signed_link_opens_the_photo(session, client, extension, content_type):
    person = _person_with_photo(session, _user(session), extension=extension)

    response = client.get(_url(person))

    assert response.status_code == 200
    assert response.content == PHOTO
    assert response.headers["content-type"] == content_type
    assert response.headers["cache-control"].startswith("private")
    assert response.headers["x-content-type-options"] == "nosniff"


def test_link_does_not_reveal_where_the_photo_is_stored(session):
    person = _person_with_photo(session, _user(session))

    assert Path(person.profile_image_path).name not in _url(person)


def test_photo_needs_a_valid_signature(session, client):
    owner, other = _user(session), _user(session)
    person = _person_with_photo(session, owner)
    second = _person_with_photo(session, owner, name="Grace")
    url = _url(person)
    path = urlsplit(url).path
    sig = parse_qs(urlsplit(url).query)["sig"][0]

    assert client.get(path).status_code == 422
    assert client.get(url.replace(sig, "0" * len(sig))).status_code == 403
    # Good for one person and one account only
    assert client.get(url.replace(str(person.id), str(second.id))).status_code == 403
    assert client.get(url.replace(str(owner.id), str(other.id))).status_code == 403


def test_entry_media_signature_does_not_open_a_photo(session, client):
    person = _person_with_photo(session, _user(session))
    exp = parse_qs(urlsplit(_url(person)).query)["exp"][0]
    for variant in ("original", "thumbnail"):
        entry_link = media_signing.signed_url_for_journiv(
            str(person.id), str(person.user_id), variant, int(exp)
        )
        response = client.get(f"{urlsplit(_url(person)).path}?{urlsplit(entry_link).query}")
        assert response.status_code == 403


def test_link_expires(session, client, monkeypatch):
    person = _person_with_photo(session, _user(session))
    url = _url(person)
    exp = int(parse_qs(urlsplit(url).query)["exp"][0])

    monkeypatch.setattr(
        media_signing.time, "time", lambda: exp + settings.media_signed_url_grace_seconds + 1
    )

    assert client.get(url).status_code == 403


def test_link_stays_the_same_for_a_while_and_never_outlasts_the_setting():
    def link(now: int) -> tuple[str, int]:
        url = media_signing.signed_url_for_person_photo("p", "u", 1, now=now)
        return url, int(parse_qs(urlsplit(url).query)["exp"][0])

    ttl = settings.media_thumbnail_signed_url_ttl_seconds
    step = ttl // 24
    start = step * 1000

    assert link(start)[0] == link(start + step - 1)[0]
    assert link(start)[0] != link(start + step)[0]
    for now in (start, start + step // 2, start + step - 1):
        assert ttl - step < link(now)[1] - now <= ttl


def test_removed_photo_and_missing_file_are_not_found(session, client):
    user = _user(session)
    removed = _person_with_photo(session, user)
    url = _url(removed)
    PersonService(session).remove_profile_image(user.id, removed.id)
    assert client.get(url).status_code == 404

    lost = _person_with_photo(session, user, name="Grace")
    (Path(settings.media_root) / lost.profile_image_path).unlink()
    assert client.get(_url(lost)).status_code == 404


def test_media_folder_is_not_public(session, client):
    person = _person_with_photo(session, _user(session))

    response = client.get(f"/media/{person.profile_image_path}")
    assert response.status_code == 404

    # The request alone would miss a mount set up with another folder.
    static_mounts = [
        route.path
        for route in app.routes
        if isinstance(route, Mount) and isinstance(route.app, StaticFiles)
    ]
    assert static_mounts == ["/static"]
