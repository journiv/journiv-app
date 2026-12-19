"""Import results must not carry the ID of every imported item."""
from datetime import datetime, timezone

from app.models.enums import ImportSourceType, JobStatus
from app.schemas.dto import ImportJobStatusResponse, ImportResultSummary


def test_saved_result_leaves_out_the_id_mappings():
    summary = ImportResultSummary(entries_created=1)
    summary.id_mappings.setdefault("entry", {})["old"] = "new"

    result = summary.model_dump()

    assert result["entries_created"] == 1
    assert "id_mappings" not in result


def test_response_leaves_out_the_id_mappings_of_older_jobs():
    response = ImportJobStatusResponse(
        id="1",
        status=JobStatus.COMPLETED,
        progress=100,
        total_items=1,
        processed_items=1,
        created_at=datetime.now(timezone.utc),
        source_type=ImportSourceType.JOURNIV,
        result_data={"entries_created": 1, "id_mappings": {"entry": {"old": "new"}}},
    )

    assert response.result_data == {"entries_created": 1}
