import inspect
import io
import uuid
from datetime import date, datetime, timezone
from pathlib import Path

import anyio.to_thread
import httpx
import pytest
from PIL import Image
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine

from app.api.v1.endpoints.entries import download_entry_pdf
from app.integrations.immich import ImmichAssetNotFoundError
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.enums import MediaType, UploadStatus
from app.models.journal import Journal
from app.models.moment import Moment, MomentMedia
from app.models.user import User
from app.services import pdf_media
from app.services.pdf_media import PDFMediaError, PDFMediaSources
from app.services.pdf_service import EntryPDFService, PDFService

OWNER = uuid.uuid4()
IMMICH_URL = "https://journal.example.com/api/v1/integrations/immich/proxy/a/original?sig=1"


def _write(path: Path, content: bytes = b"jpg") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    return path


def _jpeg(color: str) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (60, 40), color).save(buffer, "JPEG")
    return buffer.getvalue()


def _media(**fields) -> MomentMedia:
    return MomentMedia(
        id=uuid.uuid4(),
        moment_id=uuid.uuid4(),
        media_type=MediaType.IMAGE,
        file_size=1,
        mime_type="image/jpeg",
        upload_status=UploadStatus.COMPLETED,
        **fields,
    )


@pytest.fixture
def root(tmp_path: Path) -> Path:
    media_root = tmp_path.resolve() / "media"
    media_root.mkdir()
    return media_root


# --- Files -------------------------------------------------------------------


@pytest.mark.parametrize("folder", [f"{OWNER}/images", "images"])
def test_loads_registered_files_of_the_owner(root: Path, folder: str):
    sources = PDFMediaSources(root, OWNER)
    url = sources.add_file(_write(root / folder / "photo é.jpg"))

    assert sources.load(url) == (b"jpg", "image/jpeg")


def test_refuses_media_files_that_were_not_registered(root: Path):
    sources = PDFMediaSources(root, OWNER)
    sources.add_file(_write(root / str(OWNER) / "images" / "a.jpg"))
    other = _write(root / str(OWNER) / "images" / "b.jpg")

    with pytest.raises(PDFMediaError):
        sources.load(other.as_uri())


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "http://127.0.0.1:8000/api/v1/health",
        "https://example.com/photo.jpg",
        "data:image/png;base64,AAAA",
        "ftp://example.com/photo.jpg",
    ],
)
def test_refuses_every_other_url(root: Path, url: str):
    with pytest.raises(PDFMediaError):
        PDFMediaSources(root, OWNER).load(url)


def test_refuses_traversal_from_a_registered_url(root: Path):
    secret = _write(root.parent / "secret.txt")
    sources = PDFMediaSources(root, OWNER)
    url = sources.add_file(_write(root / str(OWNER) / "images" / "a.jpg"))

    with pytest.raises(PDFMediaError):
        sources.load(f"{url}/../../../../{secret.name}")


def test_refuses_files_outside_the_media_folder(root: Path):
    secret = _write(root.parent / "secret.txt")
    sibling = _write(root.parent / "media-backup" / "a.jpg")
    link = root / str(OWNER) / "images" / "link.jpg"
    link.parent.mkdir(parents=True)
    link.symlink_to(secret)
    sources = PDFMediaSources(root, OWNER)

    for path in (secret, sibling, link, root / "images" / ".." / ".." / "secret.txt"):
        with pytest.raises(PDFMediaError, match="outside"):
            sources.add_file(path)


def test_refuses_a_file_replaced_by_a_link_after_it_was_registered(root: Path):
    secret = _write(root.parent / "secret.txt")
    photo = _write(root / str(OWNER) / "images" / "a.jpg")
    sources = PDFMediaSources(root, OWNER)
    url = sources.add_file(photo)
    photo.unlink()
    photo.symlink_to(secret)

    with pytest.raises(PDFMediaError, match="outside"):
        sources.load(url)


def test_refuses_another_users_file(root: Path):
    path = _write(root / str(uuid.uuid4()) / "images" / "a.jpg")

    with pytest.raises(PDFMediaError, match="another user"):
        PDFMediaSources(root, OWNER).add_file(path)


def test_refuses_folders_and_missing_files(root: Path):
    sources = PDFMediaSources(root, OWNER)

    for path in (root, root / "images" / "gone.jpg"):
        with pytest.raises(PDFMediaError, match="not found"):
            sources.add_file(path)


def test_media_record_pointing_at_another_users_file_is_not_exported(root: Path):
    _write(root / str(uuid.uuid4()) / "images" / "a.jpg")
    other = next(root.rglob("a.jpg")).relative_to(root)
    service = EntryPDFService(session=None)
    service.media_service.media_root = root
    media = _media(file_path=str(other))
    sources = PDFMediaSources(root, OWNER)

    resolver = service._build_media_url_resolver(
        media_items=[media], user_id=OWNER, sources=sources
    )

    with pytest.raises(PDFMediaError):
        sources.load(resolver("image", str(media.id)))


# --- Immich ------------------------------------------------------------------


def _immich_response(status: int = 200, content_type: str = "image/jpeg") -> httpx.Response:
    return httpx.Response(
        status,
        content=b"from immich",
        headers={"content-type": content_type},
        request=httpx.Request("GET", "http://immich.example.com"),
    )


async def _load_in_worker_thread(sources: PDFMediaSources, url: str = IMMICH_URL):
    return await anyio.to_thread.run_sync(sources.load, url)


async def test_loads_immich_assets_from_immich(root: Path, monkeypatch):
    calls = []

    async def fetch(**kwargs):
        calls.append(kwargs)
        return _immich_response()

    monkeypatch.setattr(pdf_media, "fetch_proxy_asset", fetch)
    service = EntryPDFService(session=None)
    service.media_service.media_root = root
    asset_id = str(uuid.uuid4())
    media = _media(external_provider="immich", external_asset_id=asset_id)
    sources = PDFMediaSources(root, OWNER)
    resolver = service._build_media_url_resolver(
        media_items=[media], user_id=OWNER, sources=sources
    )

    # An entry can refer to the asset by our ID or by an old proxy URL.
    for source in (
        str(media.id),
        f"/api/v1/integrations/immich/proxy/{asset_id}/original?sig=old",
    ):
        url = resolver("image", source)
        assert await _load_in_worker_thread(sources, url) == (b"from immich", "image/jpeg")

    assert calls[0]["user_id"] == OWNER
    assert calls[0]["asset_id"] == asset_id
    assert calls[0]["variant"] == "original"


@pytest.mark.parametrize("error", [httpx.ConnectError("down"), TimeoutError()])
async def test_stops_asking_immich_once_it_does_not_respond(root, monkeypatch, error):
    calls = []

    async def fetch(**kwargs):
        calls.append(kwargs)
        raise error

    monkeypatch.setattr(pdf_media, "fetch_proxy_asset", fetch)
    sources = PDFMediaSources(root, OWNER)
    sources.add_immich_asset(IMMICH_URL, "a", "original")

    with pytest.raises(type(error)):
        await _load_in_worker_thread(sources)
    with pytest.raises(PDFMediaError):
        await _load_in_worker_thread(sources)
    assert len(calls) == 1


async def test_a_missing_immich_asset_does_not_stop_the_others(root, monkeypatch):
    async def fetch(**kwargs):
        if kwargs["asset_id"] == "gone":
            raise ImmichAssetNotFoundError("gone")
        return _immich_response()

    monkeypatch.setattr(pdf_media, "fetch_proxy_asset", fetch)
    sources = PDFMediaSources(root, OWNER)
    sources.add_immich_asset(IMMICH_URL, "gone", "original")
    sources.add_immich_asset(IMMICH_URL + "2", "here", "original")

    with pytest.raises(PDFMediaError):
        await _load_in_worker_thread(sources)
    assert (await _load_in_worker_thread(sources, IMMICH_URL + "2"))[0] == b"from immich"


@pytest.mark.parametrize(
    "response",
    [_immich_response(500), _immich_response(content_type="text/html")],
)
async def test_refuses_immich_answers_that_are_not_images(root, monkeypatch, response):
    async def fetch(**kwargs):
        return response

    monkeypatch.setattr(pdf_media, "fetch_proxy_asset", fetch)
    sources = PDFMediaSources(root, OWNER)
    sources.add_immich_asset(IMMICH_URL, "a", "original")

    with pytest.raises(PDFMediaError):
        await _load_in_worker_thread(sources)


async def test_rejected_immich_key_is_recorded_on_the_integration(root, monkeypatch):
    recorded = []

    async def fetch(**kwargs):
        return _immich_response(401)

    async def record(user_id, provider, message):
        recorded.append((user_id, message))

    monkeypatch.setattr(pdf_media, "fetch_proxy_asset", fetch)
    monkeypatch.setattr("app.integrations.router._update_integration_error_state", record)
    sources = PDFMediaSources(root, OWNER)
    sources.add_immich_asset(IMMICH_URL, "a", "original")

    with pytest.raises(PDFMediaError):
        await _load_in_worker_thread(sources)
    assert recorded == [(OWNER, "Authentication failed")]


@pytest.mark.parametrize("published", [False, True])
async def test_only_the_owners_export_reads_from_their_immich(root, monkeypatch, published):
    """Anyone can download a published PDF, so it must not use the owner's Immich."""
    immich_calls = []

    async def fetch(**kwargs):
        immich_calls.append(kwargs["asset_id"])
        return _immich_response()

    monkeypatch.setattr(pdf_media, "fetch_proxy_asset", fetch)
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        user = User(email="writer@example.com", password="hashed", name="Writer")
        session.add(user)
        session.flush()
        journal = Journal(user_id=user.id, title="Journal")
        moment = Moment(
            user_id=user.id,
            logged_at_utc=datetime.now(timezone.utc),
            logged_date_tz=date(2026, 1, 1),
            logged_timezone="UTC",
        )
        session.add_all([journal, moment])
        session.flush()
        _write(root / str(user.id) / "images" / "a.jpg")
        local = _media(file_path=f"{user.id}/images/a.jpg")
        immich = _media(external_provider="immich", external_asset_id="asset-1")
        local.moment_id = immich.moment_id = moment.id
        entry = Entry(
            user_id=user.id,
            journal_id=journal.id,
            moment_id=moment.id,
            title="Trip",
            content_delta={"ops": [{"insert": "Trip\n"}]},
            is_published=True,
            public_id="trip-1",
        )
        session.add_all([local, immich, entry])
        session.commit()

        service = EntryPDFService(session)
        service.media_service.media_root = root
        rendered = {}

        def render(**kwargs):
            rendered.update(kwargs)
            return io.BytesIO()

        monkeypatch.setattr(service.pdf_service, "generate_pdf_stream", render)
        if published:
            service.generate_published_entry_pdf(identifier="trip-1")
        else:
            service.generate_owned_entry_pdf(entry_id=entry.id, user_id=user.id)

        sources = rendered["media_sources"]
        resolve = rendered["media_url_resolver"]
        local_url = resolve("image", str(local.id))
        immich_url = resolve("image", str(immich.id))

    assert sources.load(local_url) == (b"jpg", "image/jpeg")
    if published:
        with pytest.raises(PDFMediaError):
            await _load_in_worker_thread(sources, immich_url)
        assert immich_calls == []
    else:
        assert (await _load_in_worker_thread(sources, immich_url))[0] == b"from immich"
        assert immich_calls == ["asset-1"]


def test_pdf_endpoint_runs_in_a_worker_thread():
    """An async endpoint would block the event loop that has to call Immich."""
    assert not inspect.iscoroutinefunction(download_entry_pdf)


# --- Rendering (needs WeasyPrint's system libraries) ---------------------------


@pytest.fixture
def weasyprint():
    try:
        import weasyprint
    except OSError:
        pytest.skip("WeasyPrint's system libraries are not installed")
    return weasyprint


def _render(sources: PDFMediaSources, url: str) -> bytes:
    return PDFService().generate_pdf(
        title="Trip",
        delta_content={"ops": [{"insert": {"image": "x"}}, {"insert": "\n"}]},
        media_url_resolver=lambda _type, _source: url,
        media_sources=sources,
    )


def test_pdf_contains_the_local_image(weasyprint, root: Path):
    sources = PDFMediaSources(root, OWNER)
    url = sources.add_file(_write(root / str(OWNER) / "images" / "a.jpg", _jpeg("red")))

    assert b"/Subtype /Image" in _render(sources, url)


def test_pdf_shows_a_placeholder_for_a_refused_image(weasyprint, root: Path, monkeypatch):
    served = []
    original = PDFMediaSources.fetch

    def fetch(self, url):
        response = original(self, url)
        served.append(response.content_type)
        return response

    monkeypatch.setattr(PDFMediaSources, "fetch", fetch)

    pdf = _render(PDFMediaSources(root, OWNER), "file:///etc/hostname")

    assert pdf.startswith(b"%PDF-")
    assert b"/Subtype /Image" not in pdf
    assert served == ["image/svg+xml"]


def test_svg_image_cannot_read_other_files(weasyprint, root: Path):
    secret = _write(root.parent / "secret.jpg", _jpeg("blue"))
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40">'
        f'<image href="{secret.as_uri()}" width="60" height="40"/></svg>'
    )
    sources = PDFMediaSources(root, OWNER)
    url = sources.add_file(
        _write(root / str(OWNER) / "images" / "a.svg", svg.encode())
    )

    assert b"/Subtype /Image" not in _render(sources, url)


def test_loads_immich_assets_without_an_event_loop(root, monkeypatch):
    # A background export renders outside any event loop.
    async def fetch(**kwargs):
        return _immich_response()

    closed = []

    async def close():
        closed.append(True)

    monkeypatch.setattr(pdf_media, "fetch_proxy_asset", fetch)
    monkeypatch.setattr(pdf_media, "close_proxy_client", close)
    sources = PDFMediaSources(root, OWNER)
    sources.add_immich_asset(IMMICH_URL, "a", "original")

    with pytest.raises(RuntimeError):
        sources.load(IMMICH_URL)  # outside a loop, a fetch has nowhere to run
    with sources.immich_loop():
        assert sources.load(IMMICH_URL) == (b"from immich", "image/jpeg")
    assert closed == [True, True]


# --- Photos for journal PDFs --------------------------------------------------


def _encoded(size, fmt: str, mode: str = "RGB", color="red") -> bytes:
    buffer = io.BytesIO()
    Image.new(mode, size, color).save(buffer, fmt)
    return buffer.getvalue()


def _opened(body: bytes):
    return Image.open(io.BytesIO(body))


def test_a_small_jpeg_is_passed_through_unchanged():
    body = _encoded((800, 600), "JPEG")
    assert pdf_media._printable(body, "image/jpeg") == (body, "image/jpeg")


@pytest.mark.parametrize("fmt, content_type", [("PNG", "image/png"), ("WEBP", "image/webp")])
def test_other_formats_become_a_jpeg(fmt, content_type):
    body, out_type = pdf_media._printable(_encoded((800, 600), fmt), content_type)
    assert out_type == "image/jpeg"
    assert _opened(body).format == "JPEG"
    assert _opened(body).size == (800, 600)


def test_a_large_photo_is_scaled_to_the_printable_size():
    body, _ = pdf_media._printable(_encoded((6000, 3000), "JPEG"), "image/jpeg")
    assert _opened(body).size == (pdf_media.PRINTABLE_MAX_EDGE, pdf_media.PRINTABLE_MAX_EDGE // 2)


def test_transparency_is_laid_on_white():
    body, _ = pdf_media._printable(_encoded((40, 40), "PNG", "RGBA", (0, 0, 0, 0)), "image/png")
    assert _opened(body).convert("RGB").getpixel((20, 20)) > (250, 250, 250)


@pytest.mark.parametrize(
    "body, content_type",
    [(b"not an image", "image/png"), (pdf_media.UNAVAILABLE_IMAGE_SVG, "image/svg+xml")],
)
def test_what_cannot_be_converted_is_left_alone(body, content_type):
    assert pdf_media._printable(body, content_type) == (body, content_type)


def test_converted_photos_are_served_from_a_file(root: Path, tmp_path: Path, weasyprint):
    # WeasyPrint reads a JPEG from the file the response names.
    png = _encoded((50, 50), "PNG")
    path = _write(root / str(OWNER) / "images" / "a.png", png)
    printable_dir = tmp_path / "printable"
    plain = PDFMediaSources(root, OWNER)
    printable = PDFMediaSources(root, OWNER, printable_dir=printable_dir)

    assert plain.fetch(plain.add_file(path)).read() == png
    response = printable.fetch(printable.add_file(path))
    assert response.path is not None
    assert Path(response.path).parent == printable_dir
    assert _opened(Path(response.path).read_bytes()).format == "JPEG"


def test_a_small_jpeg_is_served_from_its_own_file(root: Path, tmp_path: Path, weasyprint):
    jpeg = _encoded((50, 50), "JPEG")
    path = _write(root / str(OWNER) / "images" / "a.jpg", jpeg)
    sources = PDFMediaSources(root, OWNER, printable_dir=tmp_path / "printable")
    url = sources.add_file(path)
    assert sources.fetch(url).url == url
    assert not (tmp_path / "printable").exists()
