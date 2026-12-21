"""
Celery tasks for export operations.
"""
from pathlib import Path
from uuid import UUID

from sqlmodel import Session

from app.core.celery_app import celery_app
from app.core.database import engine
from app.core.logging_config import log_error, log_info, log_warning
from app.models.enums import ExportFormat, JobStatus
from app.models.export_job import ExportJob
from app.services.export_service import ExportService
from app.services.pdf_export import PDFExportError
from app.utils.import_export.cancellation import JobCancelledError, raise_if_cancelled
from app.utils.import_export.constants import ProgressStages
from app.utils.import_export.progress_utils import create_throttled_progress_callback

EXPORT_FAILED_MESSAGE = "The export failed. The server log has the details."


@celery_app.task(name="app.tasks.export.process_export_job")
def process_export_job(job_id: str):
    """
    Process an export job asynchronously.

    Args:
        job_id: Export job ID (UUID string)

    Returns:
        Dictionary with export results
    """
    job_uuid = UUID(job_id)

    with Session(engine) as db:
        try:
            # Get job
            job = db.get(ExportJob, job_uuid)
            if not job:
                log_error(f"Export job not found: {job_id}", job_id=job_id)
                return {
                    "status": "not_found",
                    "error": "Job not found"
                }

            if job.status == JobStatus.CANCELLED:
                log_info(
                    f"Export job {job_id} was cancelled before it started",
                    job_id=job_id,
                )
                return {"status": "cancelled"}

            log_info(f"Processing export job {job_id}", job_id=job_id, user_id=str(job.user_id))

            def check_cancelled() -> None:
                """Abort the job at the next safe point if it was cancelled."""
                raise_if_cancelled(db, ExportJob, job_uuid)
                # Release the read transaction immediately. This check runs every
                # N media files while the archive is written, which for large
                # exports (hundreds of MB) can span minutes. Holding a SQLite read
                # transaction open that long makes the final "mark completed"
                # write fail with SQLITE_BUSY_SNAPSHOT ("database is locked") the
                # moment any other connection commits a write in between.
                db.commit()

            # Mark as running
            job.mark_running()
            db.commit()

            # Create export service
            export_service = ExportService(db)

            if job.export_format == ExportFormat.MARKDOWN_VAULT:
                total_moments = export_service.count_moments(
                    user_id=job.user_id,
                    export_type=job.export_type,
                    journal_ids=job.journal_ids,
                )
                job.total_items = total_moments
                job.processed_items = 0
                job.set_progress(ProgressStages.EXPORT_BUILDING_DATA)
                db.commit()

                # The vault builder streams the whole vault chunk-by-chunk
                # rather than building an in-memory DTO first, so there is no
                # separate "build" stage to report granular progress for —
                # move straight to the zip stage, which does check
                # cancellation as it consumes the builder's entries.
                job.set_progress(ProgressStages.EXPORT_CREATING_ZIP)
                db.commit()

                output_path, file_size, stats = export_service.create_markdown_vault_zip(
                    user_id=job.user_id,
                    export_type=job.export_type,
                    journal_ids=job.journal_ids,
                    include_media=job.include_media,
                    cancellation_check=check_cancelled,
                )
                # Kept on the job only, not again in result_data.
                for warning in stats.pop("warnings", []):
                    job.add_warning(warning)
            elif job.export_format == ExportFormat.PDF:
                job.total_items = export_service.count_entries(
                    user_id=job.user_id,
                    export_type=job.export_type,
                    journal_ids=job.journal_ids,
                    start_date=job.start_date,
                    end_date=job.end_date,
                )
                job.processed_items = 0
                job.set_progress(ProgressStages.EXPORT_BUILDING_DATA)
                db.commit()

                # Rendering is the whole job (there is no separate zip stage
                # to speak of), so it spans the range up to finalizing. The
                # builder reports the renderable total, which drops any
                # journals it skipped for size.
                handle_progress = create_throttled_progress_callback(
                    job=job,
                    db=db,
                    start_progress=ProgressStages.EXPORT_BUILDING_DATA,
                    end_progress=ProgressStages.EXPORT_FINALIZING,
                    commit_interval=10,
                    percentage_threshold=5,
                    cancellation_check=check_cancelled,
                )

                output_path, file_size, stats = export_service.create_pdf_export(
                    user_id=job.user_id,
                    export_type=job.export_type,
                    journal_ids=job.journal_ids,
                    include_media=job.include_media,
                    include_entryless=job.include_entryless,
                    start_date=job.start_date,
                    end_date=job.end_date,
                    cancellation_check=check_cancelled,
                    progress_callback=handle_progress,
                )
                for warning in stats.pop("warnings", []):
                    job.add_warning(warning)
            else:
                total_entries = export_service.count_entries(
                    user_id=job.user_id,
                    export_type=job.export_type,
                    journal_ids=job.journal_ids,
                )
                job.total_items = total_entries
                job.processed_items = 0
                db.commit()

                # Update progress: Building export data (set minimum)
                job.set_progress(ProgressStages.EXPORT_BUILDING_DATA)
                db.commit()

                # Create throttled progress callback for data building stage
                # Progress range: 10% (BUILDING_DATA) to 50% (CREATING_ZIP)
                handle_progress = create_throttled_progress_callback(
                    job=job,
                    db=db,
                    start_progress=ProgressStages.EXPORT_BUILDING_DATA,
                    end_progress=ProgressStages.EXPORT_CREATING_ZIP,
                    commit_interval=10,
                    percentage_threshold=5,
                    cancellation_check=check_cancelled,
                )

                # Build export data
                export_data = export_service.build_export_data(
                    user_id=job.user_id,
                    export_type=job.export_type,
                    journal_ids=job.journal_ids,
                    include_media=job.include_media,
                    total_entries=total_entries,
                    progress_callback=handle_progress,
                )

                # Update progress: Creating ZIP (ensure minimum, but don't regress)
                current_progress = job.progress or ProgressStages.EXPORT_CREATING_ZIP
                job.set_progress(max(current_progress, ProgressStages.EXPORT_CREATING_ZIP))
                db.commit()

                # Create ZIP archive. The media copy is the long pole of a real
                # export, so the archiver checks for cancellation between files.
                output_path, file_size, stats = export_service.create_export_zip(
                    export_data=export_data,
                    user_id=job.user_id,
                    include_media=job.include_media,
                    cancellation_check=check_cancelled,
                )

            # Update progress: Finalizing (ensure minimum, but don't regress)
            current_progress = job.progress or ProgressStages.EXPORT_FINALIZING
            job.set_progress(max(current_progress, ProgressStages.EXPORT_FINALIZING))
            db.commit()

            # A cancellation that arrived during the zip step must still win over
            # the success path below (re-reads the row before committing).
            check_cancelled()

            # Mark as completed
            job.total_items = job.total_items or stats.get("entry_count", 0)
            job.processed_items = job.total_items
            job.mark_completed(
                file_path=str(output_path),
                file_size=file_size,
                result_data=stats,
                # A PDF export that skipped an oversized journal still has a
                # file to download; the skip is what the warnings explain.
                partial=bool(stats.get("skipped_journal_count")),
            )
            db.commit()

            log_info(
                f"Export job {job_id} completed successfully",
                job_id=job_id,
                user_id=str(job.user_id),
                file_size=file_size,
                entry_count=stats.get("entry_count", stats.get("moment_count", 0)),
                media_count=stats.get("media_count", 0)
            )

            return {
                "status": "completed",
                "file_path": str(output_path),
                "file_size": file_size,
                "stats": stats,
            }

        except JobCancelledError:
            db.rollback()
            # Drop a finished export file that the cancellation raced past, so a
            # cancelled job never leaves a downloadable file behind.
            orphan_output = locals().get("output_path")
            if orphan_output is not None:
                try:
                    Path(orphan_output).unlink(missing_ok=True)
                except OSError as cleanup_error:
                    log_warning(
                        f"Could not remove cancelled export file: {cleanup_error}",
                        job_id=job_id,
                    )
            job = db.get(ExportJob, job_uuid)
            if job and job.status != JobStatus.CANCELLED:
                job.mark_cancelled()
            db.commit()
            log_info(f"Export job {job_id} cancelled", job_id=job_id)
            return {"status": "cancelled"}
        except Exception as e:
            # Mark as failed
            user_id = None
            try:
                # A failed commit leaves the session unusable until rolled back,
                # and the job would then stay "running" forever.
                db.rollback()
                job = db.get(ExportJob, job_uuid)
                if job:
                    user_id = str(job.user_id)
                    # Other exceptions can name server paths; they go to the
                    # log below, and the user sees a plain message.
                    job.mark_failed(
                        str(e) if isinstance(e, PDFExportError) else EXPORT_FAILED_MESSAGE
                    )
                    db.commit()
            except Exception as cleanup_error:
                # Log secondary failure but still return main error
                log_error(cleanup_error, job_id=job_id, context="failed_to_mark_job_failed")

            log_error(e, job_id=job_id, user_id=user_id)

            return {
                "status": "failed",
                "error": str(e),
            }
        finally:
            if "export_service" in locals():
                try:
                    export_service.cleanup_old_exports()
                except Exception as cleanup_error:
                    log_warning(f"Export cleanup failed: {cleanup_error}", job_id=job_id)
