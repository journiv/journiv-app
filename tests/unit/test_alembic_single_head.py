"""Startup runs `alembic upgrade head`; with two heads it fails and the server
never starts. Two branches that each add a migration from the same parent
produce two heads once both are merged: re-point the later one's
down_revision at the other."""

from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

ROOT = Path(__file__).resolve().parents[2]


def test_migrations_have_exactly_one_head():
    config = Config(str(ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(ROOT / "alembic"))

    heads = ScriptDirectory.from_config(config).get_heads()

    assert len(heads) == 1, f"Alembic has {len(heads)} heads: {heads}"


def test_revision_ids_are_unique():
    """Alembic only warns about a reused ID and silently keeps one file."""
    import re

    pattern = re.compile(r"""^revision(?::\s*str)?\s*=\s*["']([^"']+)["']""", re.M)
    seen: dict[str, str] = {}
    for path in sorted((ROOT / "alembic" / "versions").glob("*.py")):
        match = pattern.search(path.read_text(encoding="utf-8"))
        assert match, f"No revision ID in {path.name}"
        revision = match.group(1)
        assert revision not in seen, f"{path.name} reuses {revision} from {seen[revision]}"
        seen[revision] = path.name
