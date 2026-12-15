"""
People / Tags / Journals stub notes.

Path resolution and the collision rule live in `naming.resolve_stub_paths`;
this module builds a stub note's content once its path has been decided.
These files carry no list of Moments — Obsidian's backlinks pane is the
index, live and never stale, because every Moment note links outward to them.
"""
from dataclasses import dataclass
from typing import Optional
from uuid import UUID

from app.services.markdown_vault.delta_markdown import escape_heading_text
from app.services.markdown_vault.frontmatter import (
    JOURNIV_SCHEMA_VERSION,
    render_frontmatter,
)

MANAGED_FILE_COMMENT = "<!-- Made by Journiv. A later export may replace this file. -->"


@dataclass(frozen=True)
class PersonStubInput:
    person_id: UUID
    name: str
    nickname: Optional[str] = None


@dataclass(frozen=True)
class TagStubInput:
    tag_id: UUID
    name: str


@dataclass(frozen=True)
class JournalStubInput:
    journal_id: UUID
    title: str


def build_person_stub(p: PersonStubInput) -> str:
    frontmatter = render_frontmatter([
        ("journiv_schema", JOURNIV_SCHEMA_VERSION),
        ("journiv_person_id", str(p.person_id)),
        ("journiv_managed", True),
        ("type", "person"),
        ("name", p.name),
        ("nickname", p.nickname),
    ])
    return f"{frontmatter}\n# {escape_heading_text(p.name)}\n\n{MANAGED_FILE_COMMENT}\n"


def build_tag_stub(t: TagStubInput) -> str:
    frontmatter = render_frontmatter([
        ("journiv_schema", JOURNIV_SCHEMA_VERSION),
        ("journiv_tag_id", str(t.tag_id)),
        ("journiv_managed", True),
        ("type", "tag"),
        ("name", t.name),
    ])
    return f"{frontmatter}\n# {escape_heading_text(t.name)}\n\n{MANAGED_FILE_COMMENT}\n"


def build_journal_stub(j: JournalStubInput) -> str:
    frontmatter = render_frontmatter([
        ("journiv_schema", JOURNIV_SCHEMA_VERSION),
        ("journiv_journal_id", str(j.journal_id)),
        ("journiv_managed", True),
        ("type", "journal"),
        ("title", j.title),
    ])
    return f"{frontmatter}\n# {escape_heading_text(j.title)}\n\n{MANAGED_FILE_COMMENT}\n"
