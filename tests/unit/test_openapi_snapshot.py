"""The committed OpenAPI schema must match the backend.

`npm run api:check` only compares the generated client with the committed
schema, so a backend change that never reached that file went unnoticed.
"""
import json
import re
from pathlib import Path

SNAPSHOT = Path(__file__).resolve().parents[2] / "frontend/openapi/openapi.json"
# These routes come from the Plus module, which CI and most checkouts don't have.
PLUS_PATHS = ("/api/v1/plus/", "/pub/", "/api/v1/oembed")
# The backend's own route under /pub/ (app/api/v1/endpoints/public.py).
CORE_PUB_PATH = "/pub/{identifier}/pdf"


def _is_plus(path: str) -> bool:
    return path.startswith(PLUS_PATHS) and path != CORE_PUB_PATH


def _used_schemas(spec: dict, paths: dict) -> set[str]:
    """Names of the schemas that these paths use, directly or through others."""
    found: set[str] = set()
    waiting: list = [paths]
    while waiting:
        text = json.dumps(waiting.pop())
        for name in re.findall(r'"#/components/schemas/([^"]+)"', text):
            if name not in found:
                found.add(name)
                waiting.append(spec["components"]["schemas"][name])
    return found


def _core_only(spec: dict) -> dict:
    """Leave out the version, the Plus routes and the schemas only they use."""
    core = {path: item for path, item in spec["paths"].items() if not _is_plus(path)}
    plus = {path: item for path, item in spec["paths"].items() if _is_plus(path)}
    plus_schemas = _used_schemas(spec, plus) - _used_schemas(spec, core)
    components = dict(spec["components"])
    components["schemas"] = {
        name: schema
        for name, schema in components["schemas"].items()
        if name not in plus_schemas
    }
    info = {key: value for key, value in spec["info"].items() if key != "version"}
    return {**spec, "info": info, "paths": core, "components": components}


def _differences(committed, live, where: str = "") -> list[str]:
    if isinstance(committed, dict) and isinstance(live, dict):
        found = []
        for key in sorted(committed.keys() | live.keys()):
            place = f"{where} > {key}" if where else key
            if key not in live:
                found.append(f"{place}: only in the committed file")
            elif key not in committed:
                found.append(f"{place}: missing from the committed file")
            else:
                found += _differences(committed[key], live[key], place)
        return found
    if committed != live:
        return [f"{where}: committed {committed!r:.200}, backend {live!r:.200}"]
    return []


def test_committed_openapi_matches_the_backend():
    from app.main import app

    committed = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    live = json.loads(json.dumps(app.openapi()))

    differences = _differences(_core_only(committed), _core_only(live))

    assert not differences, (
        "frontend/openapi/openapi.json does not match the backend:\n  "
        + "\n  ".join(differences)
        + "\nUpdate it and the generated client: see 'API and server state' in "
        "frontend/docs/architecture/frontend.md."
    )


def test_committed_openapi_keeps_the_plus_routes():
    """Updating the file from a backend without Plus would drop these routes."""
    paths = json.loads(SNAPSHOT.read_text(encoding="utf-8"))["paths"]

    plus_paths = [path for path in paths if _is_plus(path)]
    missing = [
        prefix
        for prefix in PLUS_PATHS
        if not any(path.startswith(prefix) for path in plus_paths)
    ]

    assert not missing, (
        f"frontend/openapi/openapi.json has no {', '.join(missing)} routes. "
        "Run `npm run api:pull` against a backend that has Plus."
    )
