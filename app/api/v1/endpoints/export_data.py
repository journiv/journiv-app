"""
Export endpoints for creating data exports.
"""
import os
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated, List, Literal, Optional, Union

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse
from sqlmodel import Session, and_, col, or_, select

from app.api.dependencies import get_current_user
from app.core.access import all_memberships_shown
from app.core.access.export import check_export_request
from app.core.celery_app import (
    BACKGROUND_WORKER_UNREACHABLE_DETAIL,
    BROKER_UNAVAILABLE_ERRORS,
    is_celery_broker_configured,
)
from app.core.config import settings
from app.core.database import get_session
from app.core.logging_config import log_error, log_user_action, log_warning
from app.models.enums import ExportFormat, ExportType, JobStatus
from app.models.export_job import ExportJob
from app.models.user import User
from app.schemas.dto import (
    ExportJobCreateRequest,
    ExportJobListResponse,
    ExportJobStatusResponse,
)
from app.schemas.media import MediaSignedUrlResponse
from app.services.export_service import ExportService
from app.services.pdf_service import build_content_disposition
from app.tasks.export_tasks import process_export_job

router = APIRouter(prefix="/export", tags=["import-export"])

# A partial job (e.g. a PDF export that skipped an oversized journal) still
# produced a file; its warnings explain what is missing.
_DOWNLOADABLE_STATUSES = {JobStatus.COMPLETED, JobStatus.PARTIAL}


def _get_download_url(request: Request, job_id: uuid.UUID) -> Optional[str]:
    """
    Generate download URL for export job.

    Returns None if URL generation fails or job is not completed.
    """
    try:
        return str(request.url_for("download_export", job_id=str(job_id)))
    except Exception:
        return None


def _job_status_response(job: ExportJob, request: Request) -> ExportJobStatusResponse:
    return ExportJobStatusResponse(
        id=str(job.id),
        status=job.status.value,
        progress=job.progress,
        total_items=job.total_items,
        processed_items=job.processed_items,
        created_at=job.created_at,
        completed_at=job.completed_at,
        result_data=job.result_data,
        errors=job.errors,
        warnings=job.warnings,
        export_type=job.export_type.value,
        export_format=job.export_format.value,
        include_media=job.include_media,
        include_entryless=job.include_entryless,
        start_date=job.start_date,
        end_date=job.end_date,
        file_path=None,  # Don't expose internal path
        file_size=job.file_size,
        download_url=(
            _get_download_url(request, job.id)
            if job.status in _DOWNLOADABLE_STATUSES
            else None
        ),
    )


def _export_file_response(job: ExportJob, file_path: Path) -> FileResponse:
    """
    Serve an export file with a content type taken from what was produced: a
    single-journal PDF export is a bare .pdf, everything else a .zip.
    """
    if file_path.suffix.lower() == ".pdf":
        # On disk the name is unique per job; the download carries the journal's.
        result = job.result_data if isinstance(job.result_data, dict) else {}
        download_name = result.get("download_filename") or file_path.name
        return FileResponse(
            path=file_path,
            filename=file_path.name,
            media_type="application/pdf",
            headers={"Content-Disposition": build_content_disposition(str(download_name))},
        )
    return FileResponse(
        path=file_path,
        filename=file_path.name,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{file_path.name}"'},
    )


@router.post(
    "/",
    response_model=ExportJobStatusResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        202: {"description": "Export job created and queued"},
        400: {"description": "Invalid export request"},
        401: {"description": "Not authenticated"},
        403: {"description": "`export_not_allowed`: you can see a journal named but not export it"},
        501: {"description": "Not implemented"},
        500: {"description": "Internal server error"},
    }
)
async def create_export(
    export_request: ExportJobCreateRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)]
):
    """
    Create a new export job.

    The export will be processed asynchronously. Use the job ID to check status
    and download the file when completed.

    **Export Types:**
    - `full`: Export all user data (journals, entries, media, settings)
    - `journal`: Export specific journals (requires journal_ids)

    **Export Formats:**
    - `journiv`: re-importable archive (`.zip`)
    - `markdown_vault`: Obsidian-compatible notes (`.zip`)
    - `pdf`: one PDF per journal. A single journal downloads as a `.pdf`; more
      than one are delivered in a `.zip`. A journal over the entry limit is
      skipped and the job finishes as `partial` with a warning saying which.
    """
    # Pydantic already validates export_type as ExportType enum
    export_type = export_request.export_type

    # Validate journal export has journal IDs
    if export_type == ExportType.JOURNAL:
        if not export_request.journal_ids or len(export_request.journal_ids) == 0:
            raise HTTPException(
                status_code=400,
                detail="journal_ids required for journal export"
            )

    if (
        export_request.export_format != ExportFormat.PDF
        and (export_request.start_date is not None or export_request.end_date is not None)
    ):
        raise HTTPException(
            status_code=400,
            detail="start_date and end_date are only supported for PDF exports",
        )

    if (
        export_request.start_date is not None
        and export_request.end_date is not None
        and export_request.start_date > export_request.end_date
    ):
        raise HTTPException(
            status_code=400,
            detail="start_date must be before or equal to end_date",
        )

    try:
        journal_ids = [uuid.UUID(jid) for jid in export_request.journal_ids or []]
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid journal ID") from None
    if export_type == ExportType.JOURNAL and journal_ids:
        check_export_request(session, current_user.id, journal_ids)

    job: Optional[ExportJob] = None
    try:
        export_service = ExportService(session)

        # Create export job
        job = export_service.create_export(
            user_id=current_user.id,
            export_type=export_type,
            journal_ids=journal_ids or None,
            include_media=export_request.include_media,
            export_format=export_request.export_format,
            include_entryless=export_request.include_entryless,
            start_date=export_request.start_date,
            end_date=export_request.end_date,
        )

        # Queue Celery task
        if settings.environment == "test" or os.getenv("PYTEST_CURRENT_TEST"):
            with all_memberships_shown():
                process_export_job(str(job.id))
        elif is_celery_broker_configured():
            try:
                process_export_job.delay(str(job.id))
            except BROKER_UNAVAILABLE_ERRORS as e:
                try:
                    session.delete(job)
                    session.commit()
                except Exception:
                    session.rollback()
                log_warning(
                    f"Celery broker unavailable while queueing export job: {type(e).__name__}: {e}",
                    user_email=current_user.email,
                    context="export_job_dispatch",
                )
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=BACKGROUND_WORKER_UNREACHABLE_DETAIL,
                ) from None
        else:
            with all_memberships_shown():
                process_export_job(str(job.id))

        log_user_action(
            current_user.email,
            f"created export job {job.id} (type: {export_type})",
            request_id=None
        )

        # Return job status
        return _job_status_response(job, request)

    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from None
    except Exception as e:
        if job is not None:
            try:
                session.delete(job)
                session.commit()
            except Exception:
                session.rollback()
        log_error(e, request_id=None, user_email=current_user.email)
        raise HTTPException(
            status_code=500,
            detail="An error occurred while creating export job"
        ) from None


@router.get(
    "/{job_id}",
    response_model=ExportJobStatusResponse,
    responses={
        200: {"description": "Export job status"},
        401: {"description": "Not authenticated"},
        404: {"description": "Export job not found"},
        500: {"description": "Internal server error"},
    }
)
async def get_export_status(
    job_id: uuid.UUID,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)]
):
    """
    Get export job status.

    Check the progress and status of an export job. When status is 'completed',
    use the download endpoint to retrieve the file.
    """
    try:
        job = session.exec(select(ExportJob).where(ExportJob.id == job_id)).first()

        if not job:
            raise HTTPException(status_code=404, detail="Export job not found")

        # Check authorization (user can only access their own jobs)
        if job.user_id != current_user.id:
            raise HTTPException(status_code=404, detail="Export job not found")

        return _job_status_response(job, request)

    except HTTPException:
        raise
    except Exception as e:
        log_error(e, request_id=None, user_email=current_user.email)
        raise HTTPException(status_code=500, detail="An error occurred while retrieving export status") from None


@router.get(
    "/{job_id}/download",
    name="download_export",
    responses={
        200: {"description": "Export file", "content": {"application/zip": {}, "application/pdf": {}}},
        401: {"description": "Not authenticated"},
        404: {"description": "Export job not found or file not ready"},
        500: {"description": "Internal server error"},
    }
)
async def download_export(
    job_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)]
):
    """
    Download completed export file.

    Returns the ZIP archive containing the exported data and media files, or,
    for a PDF export of a single journal, that journal's PDF. A partial job
    (some journals skipped) is downloadable too.
    """
    try:
        job = session.exec(select(ExportJob).where(ExportJob.id == job_id)).first()

        if not job:
            raise HTTPException(status_code=404, detail="Export job not found")

        # Check authorization
        if job.user_id != current_user.id:
            raise HTTPException(status_code=404, detail="Export job not found")

        # Check job finished with a file
        if job.status not in _DOWNLOADABLE_STATUSES:
            raise HTTPException(
                status_code=404,
                detail=f"Export not ready (status: {job.status.value})"
            )

        # Check file exists
        if not job.file_path:
            raise HTTPException(status_code=404, detail="Export file path not found")

        # Validate file path is within export directory (prevent directory traversal)
        export_root = Path(settings.export_dir).resolve()
        file_path = Path(job.file_path).resolve()

        try:
            file_path.relative_to(export_root)
        except ValueError:
            raise HTTPException(status_code=404, detail="Invalid export file path") from None

        if not file_path.exists():
            raise HTTPException(status_code=404, detail="Export file not found on disk")

        log_user_action(
            current_user.email,
            f"downloaded export {job.id}",
            request_id=None
        )

        return _export_file_response(job, file_path)

    except HTTPException:
        raise
    except Exception as e:
        log_error(e, request_id=None, user_email=current_user.email)
        raise HTTPException(status_code=500, detail="An error occurred while downloading export") from None


@router.get(
    "/{job_id}/sign",
    response_model=MediaSignedUrlResponse,
    responses={
        401: {"description": "Not authenticated"},
        404: {"description": "Export job not found"},
    }
)
async def sign_export_url(
    job_id: uuid.UUID,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    """
    Generate a short-lived signed URL for export download.
    Useful for browser-native downloads where Authorization header cannot be added.
    """
    from app.core.signing import generate_export_signature
    from app.core.time_utils import utc_now

    # Someone else's job answers like a missing one
    job = session.exec(
        select(ExportJob).where(ExportJob.id == job_id, ExportJob.user_id == current_user.id)
    ).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Export job not found")

    # Expiration
    expires_at = int(utc_now().timestamp()) + settings.export_signed_url_expiration_seconds

    # Generate signature
    signature = generate_export_signature(
        job_id=str(job_id),
        user_id=str(current_user.id),
        expires_at=expires_at,
        secret=settings.secret_key
    )

    # Construct URL
    base_url = str(request.url_for("download_export_signed", job_id=str(job_id)))
    signed_url = f"{base_url}?uid={current_user.id}&exp={expires_at}&sig={signature}"

    return MediaSignedUrlResponse(
        signed_url=signed_url,
        expires_at=expires_at
    )


@router.get(
    "/{job_id}/download/signed",
    name="download_export_signed",
    responses={
        200: {"description": "Export file", "content": {"application/zip": {}, "application/pdf": {}}},
        403: {"description": "Invalid signature or expired"},
        404: {"description": "Export job not found or file not ready"},
        500: {"description": "Internal server error"},
    }
)
async def download_export_signed(
    job_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    uid: Annotated[uuid.UUID, Query(alias="uid")],
    exp: Annotated[int, Query(alias="exp")],
    sig: Annotated[str, Query(alias="sig")],
):
    """
    Download completed export file using a signed URL.
    Does not require Authorization header if signature is valid.
    """
    from app.core.media_signing import is_signature_expired
    from app.core.signing import verify_export_signature

    # 1. Verify Signature
    if is_signature_expired(exp, settings.media_signed_url_grace_seconds):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Signed URL expired")

    if not verify_export_signature(
        job_id=str(job_id),
        user_id=str(uid),
        expires_at=exp,
        signature=sig,
        secret=settings.secret_key,
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid signature")

    # 2. Proceed with download logic (duplicated from download_export but safely authenticated)
    try:
        job = session.exec(select(ExportJob).where(ExportJob.id == job_id)).first()

        # Someone else's job answers like a missing one
        if not job or job.user_id != uid:
            raise HTTPException(status_code=404, detail="Export job not found")

        if job.status not in _DOWNLOADABLE_STATUSES:
            raise HTTPException(
                status_code=404,
                detail=f"Export not ready (status: {job.status.value})"
            )

        if not job.file_path:
            raise HTTPException(status_code=404, detail="Export file path not found")

        export_root = Path(settings.export_dir).resolve()
        file_path = Path(job.file_path).resolve()

        try:
            file_path.relative_to(export_root)
        except ValueError:
            raise HTTPException(status_code=404, detail="Invalid export file path") from None

        if not file_path.exists():
            raise HTTPException(status_code=404, detail="Export file not found on disk")

        return _export_file_response(job, file_path)

    except HTTPException:
        raise
    except Exception as e:
        log_error(e, request_id=None, user_email=f"signed:{uid}")
        raise HTTPException(status_code=500, detail="An error occurred while downloading export") from None
@router.get(
    "/",
    response_model=Union[List[ExportJobStatusResponse], ExportJobListResponse],
    responses={
        200: {"description": "List of export jobs"},
        401: {"description": "Not authenticated"},
        500: {"description": "Internal server error"},
    }
)
async def list_exports(
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
    cursor_created_at: Annotated[datetime | None, Query()] = None,
    cursor_id: Annotated[uuid.UUID | None, Query()] = None,
    page_format: Annotated[Literal["page"] | None, Query(alias="format")] = None,
):
    """
    List export jobs for current user.

    Returns recent export jobs ordered by creation date (newest first).
    """
    try:

        stmt = select(ExportJob).where(ExportJob.user_id == current_user.id)
        if (
            page_format == "page"
            and cursor_created_at is not None
            and cursor_id is not None
        ):
            stmt = stmt.where(
                or_(
                    col(ExportJob.created_at) < cursor_created_at,
                    and_(
                        col(ExportJob.created_at) == cursor_created_at,
                        col(ExportJob.id) < cursor_id,
                    ),
                )
            )

        stmt = stmt.order_by(
            col(ExportJob.created_at).desc(), col(ExportJob.id).desc()
        )
        if page_format == "page":
            jobs = list(session.exec(stmt.limit(limit + 1)))
        else:
            # The Flutter client still consumes the legacy bare-array contract.
            jobs = list(session.exec(stmt.offset(offset).limit(limit)))

        has_more = page_format == "page" and len(jobs) > limit
        jobs = jobs[:limit]
        items = [_job_status_response(job, request) for job in jobs]

        if page_format != "page":
            return items

        return ExportJobListResponse(
            items=items,
            next_cursor_created_at=jobs[-1].created_at if has_more else None,
            next_cursor_id=str(jobs[-1].id) if has_more else None,
        )

    except Exception as e:
        log_error(e, request_id=None, user_email=current_user.email)
        raise HTTPException(status_code=500, detail="An error occurred while listing exports") from None


@router.delete(
    "/{job_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        204: {"description": "Export job deleted"},
        401: {"description": "Not authenticated"},
        404: {"description": "Export job not found"},
        409: {"description": "Cannot delete running job"},
        500: {"description": "Internal server error"},
    }
)
async def delete_export_job(
    job_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)]
):
    """
    Delete an export job record.

    This deletes the job record and the associated export file if it exists.
    Cannot delete a job that is currently running.
    """
    try:
        job = session.exec(select(ExportJob).where(ExportJob.id == job_id)).first()

        if not job:
            raise HTTPException(status_code=404, detail="Export job not found")

        # Check authorization (user can only delete their own jobs)
        if job.user_id != current_user.id:
            raise HTTPException(status_code=404, detail="Export job not found")

        if job.status == JobStatus.RUNNING:
            raise HTTPException(status_code=409, detail="Cannot delete running job")

        # Delete export file if it exists
        if job.file_path:
            # Validate file path is within export directory (prevent directory traversal)
            export_root = Path(settings.export_dir).resolve()
            file_path = Path(job.file_path).resolve()

            try:
                file_path.relative_to(export_root)
                if file_path.exists():
                    try:
                        file_path.unlink()
                    except Exception as e:
                        # Log but don't fail if file deletion fails
                        log_error(e, request_id=None, user_email=current_user.email)
            except ValueError:
                # Invalid path - log warning but don't fail deletion
                log_error(
                    Exception("Invalid export file path detected during deletion"),
                    request_id=None,
                    user_email=current_user.email,
                    context="export_file_deletion_path_validation"
                )

        # Delete job record
        session.delete(job)
        session.commit()

        log_user_action(
            current_user.email,
            f"deleted export job {job.id}",
            request_id=None
        )

        return None

    except HTTPException:
        raise
    except Exception as e:
        log_error(e, request_id=None, user_email=current_user.email)
        raise HTTPException(status_code=500, detail="An error occurred while deleting export job") from None


@router.post(
    "/{job_id}/cancel",
    response_model=ExportJobStatusResponse,
    responses={
        200: {"description": "Cancellation requested; job is now cancelled"},
        401: {"description": "Not authenticated"},
        404: {"description": "Export job not found"},
        409: {"description": "Job already finished"},
    },
)
async def cancel_export_job(
    job_id: uuid.UUID,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    """Request cooperative cancellation of a pending or running export."""
    job = session.exec(select(ExportJob).where(ExportJob.id == job_id)).first()
    if not job:
        raise HTTPException(status_code=404, detail="Export job not found")
    if job.user_id != current_user.id:
        raise HTTPException(
            status_code=404,
            detail="Export job not found",
        )
    if job.status in {
        JobStatus.COMPLETED,
        JobStatus.PARTIAL,
        JobStatus.FAILED,
        JobStatus.CANCELLED,
    }:
        raise HTTPException(
            status_code=409,
            detail=f"Job already finished (status: {job.status.value})",
        )

    job.mark_cancelled()
    session.add(job)
    session.commit()
    session.refresh(job)

    log_user_action(
        current_user.email,
        f"cancelled export job {job.id}",
        request_id=None,
    )

    return _job_status_response(job, request)
