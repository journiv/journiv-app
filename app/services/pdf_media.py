"""
Loads the images of one PDF export.

WeasyPrint's own fetcher reads any file on disk and any URL. This one loads only
the media registered for the export: files in the media folder that belong to the
entry's author, and Immich assets, which are requested from the author's Immich. It
never goes through Journiv's public address, which the server often can't reach.
"""

import io
import logging
import mimetypes
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Iterator, Optional
from uuid import UUID, uuid4

import anyio
import anyio.from_thread
import httpx

from app.core.logging_config import LogCategory
from app.integrations import service as integration_service
from app.integrations.immich import ImmichAssetNotFoundError
from app.integrations.service import close_proxy_client, fetch_proxy_asset
from app.models.integration import IntegrationProvider

if TYPE_CHECKING:
    from anyio.from_thread import BlockingPortal
    from weasyprint.urls import URLFetcherResponse

logger = logging.getLogger(LogCategory.EXPORT)

IMMICH_TIMEOUT_SECONDS = 30

# Drawn in place of an image that can't be loaded, so it isn't lost silently.
UNAVAILABLE_IMAGE_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80" viewBox="0 0 320 80">'
    '<rect x="0.5" y="0.5" width="319" height="79" fill="#f5f5f5" stroke="#cccccc"/>'
    '<text x="160" y="45" text-anchor="middle" font-family="sans-serif" font-size="14"'
    ' fill="#666666">Image unavailable</text></svg>'
).encode()


# Longest side of a photo in a journal PDF: sharp at 300 dpi across a page.
PRINTABLE_MAX_EDGE = 2400
PRINTABLE_JPEG_QUALITY = 85
_PASSTHROUGH_TYPES = {"image/svg+xml", "image/gif"}


def _printable(body: bytes, content_type: str) -> tuple[bytes, str]:
    """
    A photo as a JPEG no larger than `PRINTABLE_MAX_EDGE`.

    WeasyPrint embeds a JPEG straight from its file, but decodes and keeps
    every other format until the document is written: 700 MB of PNGs, or the
    full-size WebP copies made of iPhone photos, can fill a 1 GB worker.
    Smaller photos also keep the PDF a sensible size. A JPEG that is already
    small enough is returned unchanged (the same object).
    """
    if not content_type.startswith("image/") or content_type in _PASSTHROUGH_TYPES:
        return body, content_type
    try:
        from PIL import Image, ImageOps

        with Image.open(io.BytesIO(body)) as image:
            if image.format == "JPEG" and max(image.size) <= PRINTABLE_MAX_EDGE:
                return body, "image/jpeg"
            if image.format == "JPEG":
                # Decode at a reduced scale: far less memory for a large photo.
                image.draft("RGB", (PRINTABLE_MAX_EDGE, PRINTABLE_MAX_EDGE))
            picture = ImageOps.exif_transpose(image)
            if picture.mode in ("RGBA", "LA", "PA") or "transparency" in picture.info:
                # JPEG has no transparency: lay the image on the page's white.
                rgba = picture.convert("RGBA")
                picture = Image.new("RGB", rgba.size, "white")
                picture.paste(rgba, mask=rgba.getchannel("A"))
            picture = picture.convert("RGB")
            picture.thumbnail((PRINTABLE_MAX_EDGE, PRINTABLE_MAX_EDGE))
            out = io.BytesIO()
            picture.save(out, "JPEG", quality=PRINTABLE_JPEG_QUALITY, optimize=True)
            return out.getvalue(), "image/jpeg"
    except Exception as e:  # noqa: BLE001 - WeasyPrint may still read what Pillow can't
        logger.debug("Could not convert an image for the PDF: %s", e)
        return body, content_type


class PDFMediaError(Exception):
    """Raised when an image can't be loaded for a PDF."""


class PDFMediaSources:
    """The media one PDF may load, keyed by the URL used for it in the HTML."""

    def __init__(
        self,
        media_root: Optional[Path] = None,
        owner_id: Optional[UUID] = None,
        *,
        printable_dir: Optional[Path] = None,
    ):
        self._media_root = media_root.resolve() if media_root else None
        self._owner_id = owner_id
        # Where photos converted by `_printable` are written, for documents
        # with many photos. None leaves every image as it is.
        self._printable_dir = printable_dir
        # Each with the user it belongs to: a shared journal has several authors.
        self._files: dict[str, tuple[Path, Optional[UUID]]] = {}
        self._immich_assets: dict[str, tuple[str, str, Optional[UUID]]] = {}
        self._immich_unreachable: set[Optional[UUID]] = set()
        self._portal: Optional["BlockingPortal"] = None

    def add_file(self, path: Path, *, owner_id: Optional[UUID] = None) -> str:
        """
        Allow a media file and return the URL to use for it.

        `owner_id` is the media's author, when that isn't the export's owner.
        """
        owner_id = owner_id or self._owner_id
        resolved = self._check_file(path, owner_id)
        url = resolved.as_uri()
        self._files[url] = (resolved, owner_id)
        return url

    def add_immich_asset(
        self, url: str, asset_id: str, variant: str, *, owner_id: Optional[UUID] = None
    ) -> None:
        """Serve `url` with an asset from its author's Immich server."""
        self._immich_assets[url] = (asset_id, variant, owner_id or self._owner_id)

    def _check_file(self, path: Path, owner_id: Optional[UUID]) -> Path:
        if self._media_root is None:
            raise PDFMediaError("This export has no media files")

        resolved = path.resolve()
        if not resolved.is_relative_to(self._media_root):
            raise PDFMediaError("File is outside the media folder")

        # Media is stored in {user_id}/..., except in old installs, where it is in
        # shared folders such as images/ and only the database knows the owner.
        folder = resolved.relative_to(self._media_root).parts[:1]
        try:
            folder_user_id = UUID(folder[0]) if folder else None
        except ValueError:
            folder_user_id = None
        if folder_user_id is not None and folder_user_id != owner_id:
            raise PDFMediaError("File belongs to another user")

        if not resolved.is_file():
            raise PDFMediaError("Media file not found")
        return resolved

    def load(self, url: str) -> tuple[bytes, str]:
        """Return the content and content type of a registered URL."""
        if url in self._files:
            path = self._check_file(*self._files[url])
            content_type, _ = mimetypes.guess_type(path.name)
            body, content_type = path.read_bytes(), content_type or "application/octet-stream"
        elif url in self._immich_assets:
            body, content_type = self._load_immich_asset(*self._immich_assets[url])
        else:
            raise PDFMediaError("URL is not part of this export")
        return body, content_type

    @contextmanager
    def immich_loop(self) -> Iterator[None]:
        """
        Give Immich fetches an event loop of their own while rendering.

        The app renders single-entry PDFs in a worker thread of its own loop.
        A background export has no loop at all, so without this every Immich
        image would be replaced by the placeholder.
        """
        if not self._immich_assets or self._portal is not None:
            yield
            return
        with anyio.from_thread.start_blocking_portal() as portal:
            # The shared proxy client is bound to the loop that created it:
            # drop one left by an earlier task, and close ours afterwards.
            self._reset_proxy_client(portal)
            self._portal = portal
            try:
                yield
            finally:
                self._portal = None
                self._reset_proxy_client(portal)

    @staticmethod
    def _reset_proxy_client(portal: "BlockingPortal") -> None:
        try:
            portal.call(close_proxy_client)
        except Exception as e:  # noqa: BLE001 - a stale client may not close cleanly
            logger.debug("Could not close the Immich proxy client: %s", e)
            integration_service._proxy_client = None

    def _load_immich_asset(
        self, asset_id: str, variant: str, owner_id: Optional[UUID]
    ) -> tuple[bytes, str]:
        if owner_id in self._immich_unreachable:
            raise PDFMediaError("Immich did not respond earlier in this export")

        fetch = partial(self._fetch_immich_asset, asset_id, variant, owner_id)
        try:
            if self._portal is not None:
                return self._portal.call(fetch)
            # The HTTP client belongs to the app's event loop, and single-entry
            # PDFs are rendered in one of its worker threads.
            return anyio.from_thread.run(fetch)
        except (httpx.TransportError, TimeoutError):
            # Don't wait for the timeout again for every other image.
            self._immich_unreachable.add(owner_id)
            raise

    async def _fetch_immich_asset(
        self, asset_id: str, variant: str, owner_id: Optional[UUID]
    ) -> tuple[bytes, str]:
        if owner_id is None:
            raise PDFMediaError("This export has no owner")

        with anyio.fail_after(IMMICH_TIMEOUT_SECONDS):
            try:
                response = await fetch_proxy_asset(
                    user_id=owner_id,
                    provider=IntegrationProvider.IMMICH,
                    asset_id=asset_id,
                    variant=variant,
                )
            except ImmichAssetNotFoundError:
                raise PDFMediaError("Asset no longer exists in Immich") from None

            try:
                if response.status_code in (401, 403):
                    from app.integrations.router import _update_integration_error_state

                    await _update_integration_error_state(
                        owner_id,
                        IntegrationProvider.IMMICH,
                        "Authentication failed",
                    )
                if response.status_code != 200:
                    raise PDFMediaError(f"Immich returned {response.status_code}")

                content_type = response.headers.get("content-type", "")
                if not content_type.startswith("image/"):
                    raise PDFMediaError("Immich did not return an image")
                return await response.aread(), content_type
            finally:
                await response.aclose()

    def fetch(self, url: str) -> "URLFetcherResponse":
        """WeasyPrint `url_fetcher`: load `url`, or a placeholder if it can't be."""
        # Imported here because WeasyPrint needs system libraries to import.
        from weasyprint.urls import URLFetcherResponse

        try:
            body, content_type = self.load(url)
            if self._printable_dir is not None:
                printable, content_type = _printable(body, content_type)
                if printable is not body:
                    # WeasyPrint embeds a JPEG by reading it from the file the
                    # response names, so the converted photo must be a file.
                    self._printable_dir.mkdir(parents=True, exist_ok=True)
                    path = self._printable_dir / f"{uuid4().hex}.jpg"
                    path.write_bytes(printable)
                    return URLFetcherResponse(path.as_uri(), printable, {"Content-Type": content_type})
        except Exception as e:  # noqa: BLE001 - one bad image must not stop the export
            # Log without the query string, which holds a signature.
            logger.warning(
                "Image left out of PDF (%s: %s): %s",
                type(e).__name__,
                e,
                url.split("?")[0],
            )
            body, content_type = UNAVAILABLE_IMAGE_SVG, "image/svg+xml"
        return URLFetcherResponse(url, body, {"Content-Type": content_type})
