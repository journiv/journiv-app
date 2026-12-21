"""Ratchet for content ownership checks outside app/core/access/.

Each count is how many ``Journal|Entry|Moment|MomentMedia.user_id ==``
predicates the file has (bare or inside ``col(...)``). Sharing phase S1
moves content reads to the access layer, lowering these counts; when you
lower one, lower it here too. A count that rises fails CI: decide who may
see the content with ``app.core.access`` instead.

ALLOWED_EXCEPTIONS keep their predicates on purpose (sharing plan §5.5).
"""

BASELINE: dict[str, int] = {
    "app/api/v1/endpoints/media.py": 2,
    "app/api/v1/endpoints/moments.py": 1,
    "app/api/v1/endpoints/sync_targets.py": 1,
    "app/integrations/service.py": 1,
    "app/services/activity_service.py": 1,
    "app/services/analytics_service.py": 7,
    "app/services/entry_service.py": 7,
    "app/services/export_service.py": 4,
    "app/services/goal_service.py": 3,
    "app/services/immich_face_service.py": 1,
    "app/services/import_job_service.py": 2,
    "app/services/import_service.py": 3,
    "app/services/journal_service.py": 6,
    "app/services/markdown_vault/builder.py": 3,
    "app/services/media_service.py": 8,
    "app/services/media_storage_service.py": 1,
    "app/services/moment_lookup.py": 1,
    "app/services/moment_service.py": 7,
    "app/services/mood_service.py": 3,
    "app/services/pdf_export/journal_pdf_builder.py": 2,
    "app/services/pdf_service.py": 1,
    "app/services/person_service.py": 1,
    "app/services/prompt_service.py": 3,
    "app/services/tag_service.py": 3,
}

ALLOWED_EXCEPTIONS: dict[str, str] = {
    "app/services/activity_service.py": "author-only activity usage counts",
    "app/services/goal_service.py": "author-only goal statistics",
    "app/services/mood_service.py": "author-only mood statistics",
    "app/services/prompt_service.py": "author-only prompt usage counts",
    "app/services/import_service.py": "imports write into the importer's own journals",
    "app/services/import_job_service.py": "imports write into the importer's own journals",
    "app/services/media_storage_service.py": "reference counts and dedup over the uploader's files",
    "app/integrations/service.py": "Immich album removal for the integration's owner",
}
