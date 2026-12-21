"""Ratchet for content ownership checks outside app/core/access/.

Each count is how many ``Journal|Entry|Moment|MomentMedia.user_id ==``
predicates the file has (bare or inside ``col(...)``). Since sharing
phase S1 only the allowed exceptions have any; when you remove one, lower
its count here too. A count that rises fails CI: decide who may
see the content with ``app.core.access`` instead.

ALLOWED_EXCEPTIONS keep their predicates on purpose (sharing plan §5.5).
"""

BASELINE: dict[str, int] = {
    # Phase S1 moved every content read and write into the access layer;
    # what is left is exactly the allowed exceptions below.
    "app/integrations/service.py": 1,
    "app/services/activity_service.py": 1,
    "app/services/goal_service.py": 3,
    "app/services/import_job_service.py": 2,
    "app/services/import_service.py": 3,
    "app/services/media_storage_service.py": 1,
    "app/services/mood_service.py": 3,
    "app/services/prompt_service.py": 3,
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
