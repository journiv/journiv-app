"""
Loads the images of one PDF export.

WeasyPrint's own fetcher reads any file on disk and any URL. This one loads only
the media registered for the export: files in the media folder that belong to the
entry's owner, and Immich assets, which are requested from Immich itself. It
never goes through Journiv's public address, which the server often can't reach.
"""

import logging
import mimetypes
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Optional
from uuid import UUID

import anyio
import anyio.from_thread
import httpx

from app.core.logging_config import LogCategory
from app.integrations.immich import ImmichAssetNotFoundError
from app.integrations.service import fetch_proxy_asset
from app.models.integration import IntegrationProvider

if TYPE_CHECKING:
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


class PDFMediaError(Exception):
    """Raised when an image can't be loaded for a PDF."""


class PDFMediaSources:
    """The media one PDF may load, keyed by the URL used for it in the HTML."""

    def __init__(
        self,
        media_root: Optional[Path] = None,
        owner_id: Optional[UUID] = None,
    ):
        self._media_root = media_root.resolve() if media_root else None
        self._owner_id = owner_id
        self._files: dict[str, Path] = {}
        self._immich_assets: dict[str, tuple[str, str]] = {}
        self._immich_unreachable = False

    def add_file(self, path: Path) -> str:
        """Allow a media file and return the URL to use for it."""
        resolved = self._check_file(path)
        url = resolved.as_uri()
        self._files[url] = resolved
        return url

    def add_immich_asset(self, url: str, asset_id: str, variant: str) -> None:
        """Serve `url` with an asset from the owner's Immich server."""
        self._immich_assets[url] = (asset_id, variant)

    def _check_file(self, path: Path) -> Path:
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
        if folder_user_id is not None and folder_user_id != self._owner_id:
            raise PDFMediaError("File belongs to another user")

        if not resolved.is_file():
            raise PDFMediaError("Media file not found")
        return resolved

    def load(self, url: str) -> tuple[bytes, str]:
        """Return the content and content type of a registered URL."""
        if url in self._files:
            path = self._check_file(self._files[url])
            content_type, _ = mimetypes.guess_type(path.name)
            return path.read_bytes(), content_type or "application/octet-stream"

        if url in self._immich_assets:
            return self._load_immich_asset(*self._immich_assets[url])

        raise PDFMediaError("URL is not part of this export")

    def _load_immich_asset(self, asset_id: str, variant: str) -> tuple[bytes, str]:
        if self._immich_unreachable:
            raise PDFMediaError("Immich did not respond earlier in this export")

        try:
            # The HTTP client belongs to the app's event loop, and PDFs are
            # rendered in a worker thread.
            return anyio.from_thread.run(
                partial(self._fetch_immich_asset, asset_id, variant)
            )
        except (httpx.TransportError, TimeoutError):
            # Don't wait for the timeout again for every other image.
            self._immich_unreachable = True
            raise

    async def _fetch_immich_asset(
        self, asset_id: str, variant: str
    ) -> tuple[bytes, str]:
        if self._owner_id is None:
            raise PDFMediaError("This export has no owner")

        with anyio.fail_after(IMMICH_TIMEOUT_SECONDS):
            try:
                response = await fetch_proxy_asset(
                    user_id=self._owner_id,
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
                        self._owner_id,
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
