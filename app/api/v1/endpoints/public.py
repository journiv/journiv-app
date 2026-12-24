"""
Public endpoints (unauthenticated).

Serves:
  GET /pub/{identifier}/pdf
"""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlmodel import Session

from app.api.dependencies import get_db
from app.core.logging_config import LogCategory
from app.core.plus_capability import plus_license_is_current
from app.services.pdf_service import (
    EntryPDFService,
    PDFEntryNotFoundError,
    build_content_disposition,
)

logger = logging.getLogger(LogCategory.API)

router = APIRouter()


@router.get("/pub/{identifier}/pdf")
def download_published_entry_pdf(
    identifier: str,
    db: Annotated[Session, Depends(get_db)],
):
    """Download a published entry as PDF. Like the entry's public page, it
    needs Journiv Plus and a current licence."""
    from app.plus import PLUS_AVAILABLE

    if not PLUS_AVAILABLE:
        raise HTTPException(
            status_code=501,
            detail="Journiv Plus features are not enabled in this deployment.",
        )
    if not plus_license_is_current(db):
        raise HTTPException(
            status_code=403,
            detail={
                "error": "license_required",
                "message": "Journiv Plus license required for this feature",
            },
        )
    pdf_service = EntryPDFService(db)
    try:
        pdf_stream, filename = pdf_service.generate_published_entry_pdf(
            identifier=identifier
        )
        return StreamingResponse(
            pdf_stream,
            media_type="application/pdf",
            headers={"Content-Disposition": build_content_disposition(filename)},
        )

    except PDFEntryNotFoundError:
        raise HTTPException(
            status_code=404, detail="Entry not found or not published"
        ) from None
    except Exception as e:
        logger.error(f"Error generating PDF for {identifier}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to generate PDF") from None
