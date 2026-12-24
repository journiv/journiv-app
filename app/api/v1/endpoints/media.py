"""
Media upload and management endpoints.
"""
import logging
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated, AsyncGenerator, List, Optional

import aiofiles
import httpx
from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse, StreamingResponse
from sqlmodel import Session, col, select
from starlette.background import BackgroundTask

from app.api.dependencies import get_current_user, get_current_user_detached
from app.core import database as database_module
from app.core.access.client_features import count_memberships_for_this_request
from app.core.celery_app import (
    BACKGROUND_WORKER_NOT_CONFIGURED_DETAIL,
    BACKGROUND_WORKER_UNREACHABLE_DETAIL,
    BROKER_UNAVAILABLE_ERRORS,
    celery_app,
    is_celery_broker_configured,
)
from app.core.config import settings
from app.core.exceptions import (
    FileTooLargeError,
    FileValidationError,
    InvalidFileTypeError,
    MediaNotFoundError,
)
from app.core.logging_config import LogCategory, log_warning
from app.core.media_signing import (
    attach_signed_urls,
    attach_signed_urls_with_original_fallback,
    is_signature_expired,
)
from app.core.signing import verify_media_signature
from app.integrations.immich import ImmichAssetNotFoundError
from app.integrations.service import fetch_proxy_asset
from app.models.enums import MediaType
from app.models.user import User
from app.schemas.entry import MomentMediaResponse
from app.schemas.media import (
    ImmichImportJobResponse,
    ImmichImportRequest,
    ImmichImportStartResponse,
    MediaBatchSignItem,
    MediaBatchSignRequest,
    MediaBatchSignResponse,
    MediaSignedUrlResponse,
)
from app.schemas.media_library import MediaLibraryPageResponse
from app.schemas.moment import PeopleMatch
from app.services import media_service as media_service_module
from app.services.import_job_service import ImportJobService
from app.services.media_service import (
    ImmichIntegrationInactiveError,
    ImmichIntegrationNotConnectedError,
)
from app.services.moment_lookup import MomentNotFoundError


async def _close_httpx_stream(response: httpx.Response) -> None:
    """Ensure streamed HTTP responses release network resources."""
    await response.aclose()

file_logger = logging.getLogger(LogCategory.FILE_UPLOADS.value)
error_logger = logging.getLogger(LogCategory.ERRORS.value)

router = APIRouter(prefix="/media", tags=["media"])


def _author_integration_unavailable() -> HTTPException:
    """Another member's Immich photo, and their Immich isn't connected."""
    return HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail={
            "code": "author_integration_unavailable",
            "message": "This photo is stored in its author's Immich, which isn't connected",
        },
    )


def _get_media_service():
    return media_service_module.MediaService()


def _handle_batch_sign_errors(batch_response: MediaBatchSignResponse) -> None:
    """
    Handle errors from batch_sign_media response.

    Raises appropriate HTTPException based on error type.
    Used by both sign_media_url and batch_sign_media endpoints.
    """
    if batch_response.errors:
        error = batch_response.errors[0]
        error_msg = error.error.lower()

        # Map specific error messages to appropriate status codes
        if "not found" in error_msg:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=error.error
            )
        elif error_msg == "author_integration_unavailable":
            raise _author_integration_unavailable()
        elif "not active" in error_msg or "integration" in error_msg:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=error.error
            )
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=error.error
            )

    # Additional check for empty results
    if not batch_response.results:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media not found"
        )


async def _send_bytes_range_requests(file_path: Path, start: int, end: int) -> AsyncGenerator[bytes, None]:
    """Async generator function to send file bytes in range for streaming."""
    async with aiofiles.open(file_path, "rb") as f:
        await f.seek(start)
        remaining = end - start + 1
        while remaining:
            chunk_size = min(8192, remaining)  # 8KB chunks
            chunk = await f.read(chunk_size)
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


class SignedMediaRequest:
    """Dependency for verifying signed media requests."""

    def __init__(
        self,
        media_id: uuid.UUID,
        uid: uuid.UUID,
        exp: int,
        sig: str,
        media_type: str,
        variant: str,
    ):
        self.media_id = media_id
        self.uid = uid
        self.exp = exp
        self.sig = sig
        self.media_type = media_type  # "journiv" or "immich"
        self.variant = variant  # "original" or "thumbnail"


def verify_signed_media_request(
    media_id: uuid.UUID,
    uid: Annotated[uuid.UUID, Query(alias="uid")],
    exp: Annotated[int, Query(alias="exp")],
    sig: Annotated[str, Query(alias="sig")],
    media_type: str = "journiv",
    variant: str = "original",
) -> SignedMediaRequest:
    """
    Dependency to verify signed media request parameters.

    Validates signature and expiration for media access.

    Raises:
        HTTPException: If signature is invalid or expired
    """
    if is_signature_expired(exp, settings.media_signed_url_grace_seconds):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Signed URL expired"
        )

    if not verify_media_signature(
        media_type,
        variant,
        str(media_id),
        str(uid),
        exp,
        sig,
        settings.secret_key,
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid signature"
        )

    return SignedMediaRequest(media_id, uid, exp, sig, media_type, variant)



@router.post(
    "/upload",
    response_model=MomentMediaResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        400: {"description": "Invalid file or validation failed"},
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        413: {"description": "File too large"},
        500: {"description": "Internal server error"},
    }
)
async def upload_media(
    current_user: Annotated[User, Depends(get_current_user_detached)],
    file: Annotated[UploadFile, File()],
    moment_id: Annotated[uuid.UUID, Form()],
    alt_text: Annotated[Optional[str], Form()] = None,
):
    """
    Upload a media file to a moment.

    Supports images, videos, and audio. Files are validated and processed in background.
    """
    media_service = _get_media_service()

    try:
        result = await media_service.upload_media(
            file=file,
            user_id=current_user.id,
            moment_id=moment_id,
            alt_text=alt_text
        )

        media_record = result["media_record"]
        full_file_path = result["full_file_path"]

        if media_record and full_file_path:
            if not is_celery_broker_configured():
                file_logger.warning(
                    "Skipping background media processing: Celery broker is not configured",
                    extra={
                        "user_id": str(current_user.id),
                        "media_id": str(media_record.id),
                    },
                )
            else:
                try:
                    celery_app.send_task(
                        "app.tasks.media.process_media_upload",
                        args=[str(media_record.id), full_file_path, str(current_user.id)]
                    )
                except Exception as e:
                    error_logger.error(
                        "Failed to queue media processing task - media will remain in PENDING state",
                        extra={
                            "user_id": str(current_user.id),
                            "media_id": str(media_record.id),
                            "error": str(e),
                            "error_type": type(e).__name__
                        },
                        exc_info=True
                    )

        response = MomentMediaResponse.model_validate(media_record)
        return attach_signed_urls_with_original_fallback(
            response,
            media_record,
            str(current_user.id),
            include_incomplete=True,
        )

    except FileTooLargeError as e:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=str(e)
        ) from None
    except FileValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        ) from None
    except InvalidFileTypeError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        ) from None
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        ) from None
    except MomentNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Moment not found"
        ) from None
    except Exception as e:
        error_logger.error(
            "Unexpected error uploading media",
            extra={"user_id": str(current_user.id), "error": str(e), "error_type": type(e).__name__},
            exc_info=True
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="An error occurred while uploading file"
        ) from None


@router.delete(
    "/{media_id}",
    status_code=status.HTTP_200_OK,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive or permission denied"},
        404: {"description": "Media not found"},
        500: {"description": "Failed to delete media"},
    }
)
async def delete_media(
    media_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(database_module.get_session)]
):
    """Delete a media file by ID."""
    media_service = _get_media_service()

    try:
        await media_service.delete_media_by_id(media_id, current_user.id, session)

        file_logger.info(
            "Media deleted successfully ",
            extra={"user_id": str(current_user.id), "media_id": str(media_id)}
        )
        return {
            "message": "Media deleted successfully",
            "media_id": str(media_id)
        }
    except MediaNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media not found"
        ) from None
    except HTTPException:
        raise
    except Exception as e:
        error_logger.error(
            "Unexpected error deleting media ",
            extra={"user_id": str(current_user.id), "media_id": str(media_id), "error": str(e)}
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="An error occurred while deleting media"
        ) from None


@router.get(
    "/{media_id}/sign",
    response_model=MediaSignedUrlResponse,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive or forbidden"},
        404: {"description": "Media not found"},
    }
)
async def sign_media_url(
    media_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(database_module.get_session)],
):
    """Generate a short-lived signed URL for media playback."""
    media_service = _get_media_service()

    # Use batch_sign_media for consistent signing logic
    batch_request = MediaBatchSignRequest(
        items=[MediaBatchSignItem(id=str(media_id), variant="original")]
    )

    batch_response = await media_service.batch_sign_media(
        batch_request, current_user.id, session
    )

    _handle_batch_sign_errors(batch_response)

    result = batch_response.results[0]
    return MediaSignedUrlResponse(
        signed_url=result.signed_url,
        expires_at=result.expires_at
    )


@router.post(
    "/batch-sign",
    response_model=MediaBatchSignResponse,
    responses={
        400: {"description": "Invalid request"},
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive or forbidden"},
    }
)
async def batch_sign_media(
    request: MediaBatchSignRequest,
    current_user: Annotated[User, Depends(get_current_user_detached)],
):
    """Batch sign media URLs for moment-owned media IDs."""
    media_service = _get_media_service()

    try:
        # Use database session context since we're called with get_current_user_detached
        # batch_sign_media handles its own queries
        with database_module.get_session_context() as session:
            batch_response = await media_service.batch_sign_media(
                request, current_user.id, session
            )

            # For batch endpoint, return the response with both results and errors
            # This allows partial success - some items may succeed while others fail
            return batch_response

    except ValueError as e:
        # Handle validation errors from the service layer
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        ) from None
    except Exception as e:
        # Handle unexpected errors
        error_logger.error(
            "Unexpected error batch signing media",
            extra={"user_id": str(current_user.id), "error": str(e)},
            exc_info=True
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to sign media URLs"
        ) from None


@router.get(
    "/{media_id}/signed",
    name="get_media_signed",
    responses={
        403: {"description": "Invalid or expired signature"},
        404: {"description": "Media not found"},
        416: {"description": "Range Not Satisfiable"},
    }
)
async def get_media_signed(
    media_id: uuid.UUID,
    uid: Annotated[uuid.UUID, Query(alias="uid")],
    exp: Annotated[int, Query(alias="exp")],
    sig: Annotated[str, Query(alias="sig")],
    range_header: Annotated[Optional[str], Header(alias="range")] = None
):
    """Get media file by ID using a short-lived signed URL."""
    if is_signature_expired(exp, settings.media_signed_url_grace_seconds):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Signed URL expired")
    if not verify_media_signature(
        "journiv",
        "original",
        str(media_id),
        str(uid),
        exp,
        sig,
        settings.secret_key,
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid signature")
    # The signature grants access; media elements can't send X-Journiv-Features
    count_memberships_for_this_request()

    media_service = _get_media_service()
    try:
        # Fetch metadata in SHORT-LIVED session, then release DB connection
        # before starting the long-running streaming operation
        external_provider = None
        external_asset_id = None
        file_info = None
        has_local_file = False

        with database_module.get_session_context() as session:
            # Fetch media record and extract required metadata
            media = media_service.get_media_by_id(media_id, uid, session)
            external_provider = media.external_provider
            external_asset_id = media.external_asset_id
            has_local_file = bool(media.file_path)
            # Immich media is fetched with its author's integration
            author_id = media_service.media_author_id(session, media)

            # For internal media, fetch file info while we have the session
            if has_local_file or external_provider != "immich":
                file_info = await media_service.get_media_file_for_serving(
                    media_id,
                    uid,
                    session,
                    range_header,
                    allow_display_version=True,
                )
        # Session is now closed - DB connection released

        # Handle Immich proxy (Outside DB Session)
        if external_provider == "immich" and not has_local_file:
            if not external_asset_id:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media not found")

            from app.models.integration import IntegrationProvider

            try:
                # fetch_proxy_asset manages its own DB session for credential lookup
                # Session is closed before streaming begins
                response = await fetch_proxy_asset(
                    user_id=author_id,
                    provider=IntegrationProvider.IMMICH,
                    asset_id=external_asset_id,
                    variant="original",
                    range_header=range_header,
                )
            except ImmichAssetNotFoundError:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media not found") from None
            except ValueError as e:
                if author_id != uid:
                    raise _author_integration_unavailable() from None
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from None
            except Exception as e:
                error_logger.exception(f"Proxy original failed: {e}")
                raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to fetch original file") from e

            if response.status_code in (401, 403, 404, 416):
                if response.status_code in (401, 403):
                    from app.integrations.router import _update_integration_error_state

                    log_warning(f"Invalid Immich token for user {author_id}")
                    await _update_integration_error_state(
                        author_id, IntegrationProvider.IMMICH, "Authentication failed"
                    )
                await _close_httpx_stream(response)
                if response.status_code in (401, 403) and author_id != uid:
                    raise _author_integration_unavailable()
                # Map proxied status codes
                if response.status_code == 404:
                     raise HTTPException(status_code=404, detail="Media not found")
                raise HTTPException(status_code=response.status_code, detail="Provider error")

            try:
                response.raise_for_status()
            except httpx.HTTPStatusError as e:
                await _close_httpx_stream(response)
                raise HTTPException(status_code=e.response.status_code, detail="Provider error") from None

            # Forward headers
            response_headers = {
                "Cache-Control": "private, max-age=3600",
                "X-Provider": "immich",
            }
            for header in ["Content-Range", "Accept-Ranges", "Content-Length"]:
                if header.lower() in response.headers:
                    response_headers[header] = response.headers[header.lower()]

            status_code = status.HTTP_206_PARTIAL_CONTENT if response.status_code == 206 else status.HTTP_200_OK

            return StreamingResponse(
                response.aiter_bytes(),
                status_code=status_code,
                media_type=response.headers.get("content-type", "application/octet-stream"),
                headers=response_headers,
                background=BackgroundTask(_close_httpx_stream, response)
            )

        # Handle Internal Media (file_info was fetched above)
        if not file_info:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media not found")

        if file_info["range_info"]:
            range_info = file_info["range_info"]
            headers = {
                "Content-Range": f"bytes {range_info['start']}-{range_info['end']}/{file_info['file_size']}",
                "Accept-Ranges": "bytes",
                "Content-Length": str(range_info['length']),
                "Cache-Control": "private, max-age=3600",
            }

            return StreamingResponse(
                _send_bytes_range_requests(
                    file_info["file_path"],
                    range_info["start"],
                    range_info["end"]
                ),
                status_code=status.HTTP_206_PARTIAL_CONTENT,
                headers=headers,
                media_type=file_info["content_type"],
            )

        return FileResponse(
            path=file_info["file_path"],
            media_type=file_info["content_type"],
            filename=file_info["filename"],
            headers={
                "Accept-Ranges": "bytes",
                "Cache-Control": "private, max-age=3600",
            },
        )
    except MediaNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media not found"
        ) from None
    except ValueError as e:
        if "Range" in str(e):
            raise HTTPException(
                status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
                detail=str(e)
            ) from None
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        ) from None
    except HTTPException:
        raise
    except Exception as e:
        error_logger.error(
            f"Error serving signed media file: {e}",
            extra={"media_id": str(media_id)},
            exc_info=True
        )
        raise HTTPException(status_code=500, detail="Failed to serve file") from None


@router.get(
    "/{media_id}/thumbnail/signed",
    name="get_media_thumbnail_signed",
    responses={
        403: {"description": "Invalid or expired signature"},
        404: {"description": "Thumbnail not found"},
    }
)
async def get_media_thumbnail_signed(
    media_id: uuid.UUID,
    uid: Annotated[uuid.UUID, Query(alias="uid")],
    exp: Annotated[int, Query(alias="exp")],
    sig: Annotated[str, Query(alias="sig")],
):
    """Get media thumbnail by ID using a short-lived signed URL."""
    if is_signature_expired(exp, settings.media_signed_url_grace_seconds):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Signed URL expired")
    if not verify_media_signature(
        "journiv",
        "thumbnail",
        str(media_id),
        str(uid),
        exp,
        sig,
        settings.secret_key,
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid signature")
    # The signature grants access; media elements can't send X-Journiv-Features
    count_memberships_for_this_request()

    media_service = _get_media_service()
    try:
        # Fetch metadata in SHORT-LIVED session, then release DB connection
        external_provider = None
        external_asset_id = None
        thumbnail_path = None
        has_local_thumbnail = False

        with database_module.get_session_context() as session:
            media = media_service.get_media_by_id(media_id, uid, session)
            external_provider = media.external_provider
            external_asset_id = media.external_asset_id
            has_local_thumbnail = bool(media.thumbnail_path)
            author_id = media_service.media_author_id(session, media)

            # For internal media, fetch thumbnail path while we have the session
            if has_local_thumbnail or external_provider != "immich":
                thumbnail_path = media_service.get_media_thumbnail_path(media)
        # Session is now closed - DB connection released

        # Handle Immich proxy for thumbnails (Outside DB Session)
        if external_provider == "immich" and not has_local_thumbnail:
            if not external_asset_id:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Thumbnail not found")

            from app.models.integration import IntegrationProvider

            try:
                # fetch_proxy_asset manages its own DB session for credential lookup
                # Session is closed before streaming begins
                response = await fetch_proxy_asset(
                    user_id=author_id,
                    provider=IntegrationProvider.IMMICH,
                    asset_id=external_asset_id,
                    variant="thumbnail",
                )
            except ValueError:
                if author_id != uid:
                    raise _author_integration_unavailable() from None
                error_logger.exception("Proxy thumbnail failed")
                raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to fetch thumbnail") from None
            except Exception as e:
                 error_logger.exception(f"Proxy thumbnail failed: {e}")
                 raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to fetch thumbnail") from e

            if response.status_code != 200:
                if response.status_code in (401, 403):
                    from app.integrations.router import _update_integration_error_state

                    log_warning(f"Invalid Immich token for user {author_id}")
                    await _update_integration_error_state(
                        author_id, IntegrationProvider.IMMICH, "Authentication failed"
                    )
                await _close_httpx_stream(response)
                if response.status_code in (401, 403) and author_id != uid:
                    raise _author_integration_unavailable()
                # If 404/401, we might want to try refreshing or just fail
                raise HTTPException(status_code=response.status_code, detail="Thumbnail not found in provider")

            return StreamingResponse(
                response.aiter_bytes(),
                media_type=response.headers.get("content-type", "image/jpeg"),
                headers={
                    "Cache-Control": "private, max-age=3600",
                    "X-Provider": "immich"
                },
                background=BackgroundTask(_close_httpx_stream, response)
            )

        # Handle Internal (thumbnail_path was fetched above)
        if not thumbnail_path:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Thumbnail not found")

        return FileResponse(thumbnail_path)
    except MediaNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Thumbnail not found"
        ) from None
    except HTTPException:
        raise
    except Exception as e:
        error_logger.error(
            "Error serving signed thumbnail",
            extra={"media_id": str(media_id), "error": str(e)}
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to serve thumbnail"
        ) from None


@router.get(
    "/{media_id}/info",
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive or forbidden"},
        404: {"description": "Media not found"},
    }
)
async def get_media_info(
    media_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(database_module.get_session)]
):
    """Get media information and metadata by ID."""
    media_service = _get_media_service()

    try:
        media = media_service.get_media_by_id(media_id, current_user.id, session)
        full_path = media_service.get_media_file_path(media)

        info = await media_service.get_media_info(str(full_path))
        return info
    except MediaNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media not found"
        ) from None
    except HTTPException:
        raise
    except Exception as e:
        error_logger.error(
            "Error getting media info",
            extra={"user_id": str(current_user.id), "media_id": str(media_id), "error": str(e)}
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to get media information"
        ) from None


@router.get(
    "/formats",
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
    }
)
async def get_supported_formats(
    current_user: Annotated[User, Depends(get_current_user)]
):
    """
    Get supported file formats.

    Returns lists of supported image, video, and audio formats.
    """
    try:
        media_service = _get_media_service()
        return media_service.get_supported_formats()
    except Exception as e:
        error_logger.error(
            "Error getting supported formats",
            extra={"user_id": str(current_user.id), "error": str(e)}
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to get supported formats"
        ) from None


@router.get(
    "",
    response_model=MediaLibraryPageResponse,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        500: {"description": "Internal server error"},
    },
)
async def get_media_library(
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(database_module.get_session)],
    limit: Annotated[int, Query(ge=1, le=200)] = 60,
    cursor_logged_at_utc: Annotated[datetime | None, Query()] = None,
    cursor_id: Annotated[uuid.UUID | None, Query()] = None,
    journal_id: Annotated[uuid.UUID | None, Query()] = None,
    media_type: Annotated[MediaType | None, Query()] = None,
    mood_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    person_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    people_match: Annotated[PeopleMatch | None, Query()] = None,
    tag_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    activity_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    goal_id: Annotated[uuid.UUID | None, Query()] = None,
):
    """A flat, paginated view of the user's completed media across all moments,
    narrowed by the same journal and entity-scope filters as ``GET /moments``."""
    if (cursor_logged_at_utc is None) ^ (cursor_id is None):
        raise HTTPException(
            status_code=400,
            detail="cursor_logged_at_utc and cursor_id must be provided together",
        )
    media_service = _get_media_service()
    try:
        items, next_cursor_logged_at_utc, next_cursor_id = media_service.get_media_library(
            session,
            current_user.id,
            limit=limit,
            cursor_logged_at_utc=cursor_logged_at_utc,
            cursor_id=cursor_id,
            journal_id=journal_id,
            media_type=media_type,
            mood_ids=mood_ids or None,
            person_ids=person_ids or None,
            people_match=people_match or PeopleMatch.any,
            tag_ids=tag_ids or None,
            activity_ids=activity_ids or None,
            goal_id=goal_id,
        )
    except Exception as exc:
        error_logger.error(
            "Error listing media library",
            extra={"user_id": str(current_user.id), "error": str(exc)},
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to list media",
        ) from None
    return MediaLibraryPageResponse(
        items=items,
        next_cursor_logged_at_utc=next_cursor_logged_at_utc,
        next_cursor_id=next_cursor_id,
    )




@router.post(
    "/import-from-immich-async",
    response_model=ImmichImportStartResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        400: {"description": "Invalid request or Immich not connected"},
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
    }
)
async def import_from_immich_async(
    request: ImmichImportRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(database_module.get_session)],
):
    """
    Start an import job for Immich assets (supports both link-only and copy modes).

    Behavior depends on integration.import_mode:
    - LINK_ONLY: Creates placeholder media and processes metadata asynchronously
    - COPY: Creates placeholder media and processes downloads asynchronously
    """
    from app.models.integration import ImportMode
    from app.services.import_job_service import ImportJobService

    if not is_celery_broker_configured():
        file_logger.warning(
            "Immich import rejected: Celery broker is not configured",
            extra={"user_id": str(current_user.id), "moment_id": str(request.moment_id)},
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=BACKGROUND_WORKER_NOT_CONFIGURED_DETAIL,
        )

    try:
        # 1. Verify Immich integration exists and is active
        media_service = _get_media_service()
        immich_integration = media_service.require_active_immich_integration(
            session, current_user.id
        )

        # 2. Verify moment exists
        from app.services.moment_lookup import MomentNotFoundError, get_editable_moment

        try:
            get_editable_moment(session, current_user.id, request.moment_id)
        except MomentNotFoundError:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Moment not found"
            ) from None

        # 3. Create job and process asynchronously via Celery
        import_service = ImportJobService(session)

        file_logger.debug(
            f"[IMMICH_IMPORT] Creating job for {len(request.asset_ids)} assets (import_mode={immich_integration.import_mode})",
            extra={"user_id": str(current_user.id), "moment_id": str(request.moment_id), "asset_ids": request.asset_ids, "import_mode": str(immich_integration.import_mode)}
        )

        try:
            job, job_created = await import_service.create_and_process_job_async(
                user_id=current_user.id,
                moment_id=request.moment_id,
                asset_ids=request.asset_ids,
                assets=request.assets
            )
        except ValueError as exc:
            # The Moment was deleted between the check above and the
            # job-creation lock.
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Moment not found"
            ) from exc
        file_logger.info(
            f"[IMMICH_IMPORT] Job {'created' if job_created else 'reused'}: {job.id}",
            extra={
                "user_id": str(current_user.id),
                "moment_id": str(request.moment_id),
                "asset_count": len(request.asset_ids),
            },
        )

        # Re-fetch placeholders for response using a fresh read session.
        # Placeholder/job transaction is committed inside create_and_process_job_async.
        from app.models.moment import MomentMedia

        with database_module.get_session_context() as read_session:
            placeholder_media = read_session.exec(
                select(MomentMedia)
                .where(MomentMedia.moment_id == request.moment_id)
                .where(MomentMedia.external_provider == "immich")
                .where(col(MomentMedia.external_asset_id).in_(request.asset_ids))
            ).all()
            signed_media = [
                attach_signed_urls(
                    MomentMediaResponse.model_validate(record),
                    str(current_user.id),
                    include_incomplete=True,
                    external_base_url=immich_integration.base_url,
                )
                for record in placeholder_media
            ]
        file_logger.debug(
            "[IMMICH_IMPORT] Placeholder fetch completed",
            extra={
                "user_id": str(current_user.id),
                "moment_id": str(request.moment_id),
                "media_count": len(placeholder_media)
            },
        )

        if not job_created:
            file_logger.info(
                f"[IMMICH_IMPORT] Reused active job {job.id}: skipping duplicate Celery dispatch",
                extra={"user_id": str(current_user.id), "job_id": str(job.id)},
            )
        elif immich_integration.import_mode == ImportMode.LINK_ONLY:
            try:
                celery_app.send_task(
                    "app.tasks.immich.process_link_only_import",
                    args=[str(job.id)]
                )
                file_logger.info(
                    f"Starting Immich import job (link-only): {len(request.asset_ids)} assets",
                    extra={"user_id": str(current_user.id), "asset_count": len(request.asset_ids)}
                )
            except BROKER_UNAVAILABLE_ERRORS as e:
                file_logger.warning(
                    "Celery broker unavailable while dispatching Immich link-only import job",
                    extra={"user_id": str(current_user.id), "job_id": str(job.id), "error": str(e)},
                )
                try:
                    job.mark_failed(BACKGROUND_WORKER_UNREACHABLE_DETAIL)
                    session.add(job)
                    session.commit()
                except Exception:
                    session.rollback()
                    file_logger.error("Failed to update job status after dispatch failure", extra={"job_id": str(job.id)})
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=BACKGROUND_WORKER_UNREACHABLE_DETAIL,
                ) from None
            except Exception as e:
                file_logger.error(
                    "Failed to dispatch Immich link-only import job",
                    extra={"user_id": str(current_user.id), "job_id": str(job.id), "error": str(e)},
                    exc_info=True
                )
                try:
                    job.mark_failed(f"Celery dispatch failed: {e}")
                    session.add(job)
                    session.commit()
                except Exception:
                    file_logger.error("Failed to update job status after dispatch failure", extra={"job_id": str(job.id)})
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Failed to queue Immich import job"
                ) from None
        else:
            try:
                celery_app.send_task(
                    "app.tasks.immich.process_copy_import",
                    args=[str(job.id)]
                )
                file_logger.info(
                    f"Starting Immich import job (copy mode): {len(request.asset_ids)} assets",
                    extra={"user_id": str(current_user.id), "asset_count": len(request.asset_ids)}
                )
            except BROKER_UNAVAILABLE_ERRORS as e:
                file_logger.warning(
                    "Celery broker unavailable while dispatching Immich copy import job",
                    extra={"user_id": str(current_user.id), "job_id": str(job.id), "error": str(e)},
                )
                job.mark_failed(BACKGROUND_WORKER_UNREACHABLE_DETAIL)
                session.add(job)
                try:
                    session.commit()
                except Exception:
                    session.rollback()
                    file_logger.error(
                        "Failed to update job status after dispatch failure",
                        extra={"user_id": str(current_user.id), "job_id": str(job.id)},
                        exc_info=True
                    )
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=BACKGROUND_WORKER_UNREACHABLE_DETAIL,
                ) from None
            except Exception as e:
                file_logger.error(
                    "Failed to dispatch Immich copy import job",
                    extra={"user_id": str(current_user.id), "job_id": str(job.id), "error": str(e)},
                    exc_info=True
                )
                job.mark_failed(f"Celery dispatch failed: {e}")
                session.add(job)
                try:
                    session.commit()
                except Exception:
                    file_logger.error(
                        "Failed to update job status after dispatch failure",
                        extra={"user_id": str(current_user.id), "job_id": str(job.id)},
                        exc_info=True
                    )
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Failed to queue Immich import job"
                ) from None

        file_logger.info(
            f"Created async import job {job.id}: processing in background",
            extra={"user_id": str(current_user.id), "job_id": str(job.id)}
        )

        file_logger.debug(
            "[IMMICH_IMPORT] Signed media build completed",
            extra={
                "user_id": str(current_user.id),
                "moment_id": str(request.moment_id),
                "media_count": len(signed_media),
            },
        )

        file_logger.info(
            "[IMMICH_IMPORT] Request completed",
            extra={
                "user_id": str(current_user.id),
                "moment_id": str(request.moment_id),
                "asset_count": len(request.asset_ids),
                "signed_media_count": len(signed_media)
            },
        )

        return ImmichImportStartResponse(
            job_id=job.id,
            status="processing",
            message=f"Import job started. Processing {len(request.asset_ids)} assets in background.",
            total_assets=len(request.asset_ids),
            media=signed_media,
        )

    except (ImmichIntegrationNotConnectedError, ImmichIntegrationInactiveError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except HTTPException:
        raise
    except Exception as e:
        error_logger.error(
            f"Failed to start async import: {e}",
            extra={"user_id": str(current_user.id)},
            exc_info=True
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to start import job"
        ) from None


@router.get(
    "/import-jobs/{job_id}",
    response_model=ImmichImportJobResponse,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Job not found"},
    }
)
async def get_import_job_status(
    job_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(database_module.get_session)],
):
    """
    Get the status of an import job.

    Poll this endpoint to track progress of an async import.
    """
    import_service = ImportJobService(session)
    job = import_service.get_job(job_id, current_user.id)

    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Import job not found"
        )

    return ImmichImportJobResponse.model_validate(job)


@router.post(
    "/immich/repair-thumbnails",
    status_code=status.HTTP_202_ACCEPTED,
    summary="Repair missing thumbnails for Immich media",
    description="""
    Manually trigger a background job to repair missing thumbnails for Immich media.
    """
)
async def repair_immich_thumbnails(
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(database_module.get_session)],
):
    """
    Repair missing thumbnails for Immich media.
    """
    from app.core.access import media_authored_by
    from app.models.moment import MomentMedia

    try:
        # Verify Immich integration exists and is active
        media_service = _get_media_service()
        media_service.require_active_immich_integration(session, current_user.id)

        # Find MomentMedia records that need thumbnail repair
        media_to_repair = session.exec(
            select(MomentMedia)
            .where(media_authored_by(current_user.id))
            .where(MomentMedia.external_provider == "immich")
            .where(col(MomentMedia.external_asset_id).is_not(None))
            .where(
                (col(MomentMedia.thumbnail_path).is_(None)) |
                (MomentMedia.thumbnail_path == "")
            )
        ).all()

        if not media_to_repair:
            return {
                "status": "completed",
                "message": "No media found that needs thumbnail repair",
                "scheduled_count": 0
            }

        # Schedule background task using Celery to ensure fresh DB session
        if not is_celery_broker_configured():
            file_logger.warning(
                "Immich thumbnail repair rejected: Celery broker is not configured",
                extra={"user_id": str(current_user.id)},
            )
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=BACKGROUND_WORKER_NOT_CONFIGURED_DETAIL,
            )

        try:
            celery_app.send_task(
                "app.tasks.immich.repair_thumbnails",
                args=[str(current_user.id), [str(m.external_asset_id) for m in media_to_repair if m.external_asset_id]]
            )
        except BROKER_UNAVAILABLE_ERRORS as e:
            file_logger.warning(
                "Celery broker unavailable while dispatching Immich thumbnail repair job",
                extra={"user_id": str(current_user.id), "error": str(e)},
            )
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=BACKGROUND_WORKER_UNREACHABLE_DETAIL,
            ) from None
        except Exception as e:
            file_logger.error(
                "Failed to dispatch Immich thumbnail repair job",
                extra={"user_id": str(current_user.id), "error": str(e)},
                exc_info=True
            )
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to start thumbnail repair"
            ) from None

        file_logger.info(
            f"Scheduled thumbnail repair for {len(media_to_repair)} Immich media",
            extra={"user_id": str(current_user.id), "count": len(media_to_repair)}
        )

        return {
            "status": "accepted",
            "message": f"Thumbnail repair scheduled for {len(media_to_repair)} media items",
            "scheduled_count": len(media_to_repair)
        }

    except (ImmichIntegrationNotConnectedError, ImmichIntegrationInactiveError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except HTTPException:
        raise
    except Exception as e:
        error_logger.error(
            f"Failed to start thumbnail repair: {e}",
            extra={"user_id": str(current_user.id)},
            exc_info=True
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to start thumbnail repair"
        ) from None


@router.post(
    "/process/moment/{moment_id}",
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        500: {"description": "Processing failed"},
    }
)
async def process_moment_media(
    moment_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(database_module.get_session)]
):
    """
    Trigger media processing for a moment.

    Generates thumbnails for images and videos that don't have them yet.
    """
    media_service = _get_media_service()

    try:
        processed_count = await media_service.process_moment_media(
            moment_id, current_user.id, session
        )

        file_logger.info(
            f"Processed {processed_count} media files for moment",
            extra={"user_id": str(current_user.id), "moment_id": str(moment_id), "processed_count": processed_count}
        )

        return {
            "message": f"Processed {processed_count} media files",
            "moment_id": str(moment_id)
        }
    except MomentNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Moment not found"
        ) from None
    except HTTPException:
        raise
    except Exception as e:
        error_logger.error(
            "Unexpected error processing moment media",
            extra={"user_id": str(current_user.id), "moment_id": str(moment_id), "error": str(e)},
            exc_info=True
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="An error occurred while processing media"
        ) from None
