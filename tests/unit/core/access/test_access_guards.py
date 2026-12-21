"""CI guards for sharing: nobody adds an ownership check or a content route
without going through the access layer (sharing plan §5.5, §5.12)."""

import re
from pathlib import Path

import pytest
from access_content_routes import CONTENT_PREFIXES, CONTENT_ROUTES, RULES
from access_ownership_baseline import ALLOWED_EXCEPTIONS, BASELINE

from app.main import app

ROOT = Path(__file__).resolve().parents[4]
OWNERSHIP_PREDICATE = re.compile(
    r"(?:col\(\s*)?\b(?:Journal|Entry|Moment|MomentMedia)\.user_id\s*\)?\s*=="
)


def _ownership_counts() -> dict[str, int]:
    counts = {}
    for path in sorted((ROOT / "app").rglob("*.py")):
        relative = path.relative_to(ROOT).as_posix()
        if relative.startswith("app/core/access/"):
            continue
        found = len(OWNERSHIP_PREDICATE.findall(path.read_text(encoding="utf-8")))
        if found:
            counts[relative] = found
    return counts


def test_ownership_checks_only_move_into_the_access_layer():
    counts = _ownership_counts()
    for path, found in counts.items():
        allowed = BASELINE.get(path, 0)
        assert found <= allowed, (
            f"{path} has {found} Journal/Entry/Moment.user_id == checks, baseline {allowed}. "
            "Use app.core.access to decide who sees content."
        )
    for path, allowed in BASELINE.items():
        assert counts.get(path, 0) == allowed, (
            f"{path} now has {counts.get(path, 0)} checks: lower its count in "
            "access_ownership_baseline.py so it can't creep back up."
        )


def test_every_exception_is_in_the_baseline():
    assert set(ALLOWED_EXCEPTIONS) <= set(BASELINE)


def _content_routes() -> set[str]:
    routes = set()
    # The OpenAPI schema lists every API route; none of the content routes
    # are hidden from it.
    for path, operations in app.openapi()["paths"].items():
        if path.removeprefix("/api/v1").startswith(CONTENT_PREFIXES):
            routes.update(f"{method.upper()} {path}" for method in operations)
    return routes


def test_every_content_route_is_classified():
    unclassified = _content_routes() - set(CONTENT_ROUTES)
    assert not unclassified, (
        "Classify these routes in tests/unit/core/access/access_content_routes.py "
        f"with the access rule they need: {sorted(unclassified)}"
    )


def test_the_classification_has_no_stale_routes():
    assert set(CONTENT_ROUTES) - _content_routes() == set()


@pytest.mark.parametrize("route", sorted(CONTENT_ROUTES))
def test_every_rule_is_known(route):
    assert CONTENT_ROUTES[route] in RULES
