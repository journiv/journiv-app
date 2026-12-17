"""Vault README.md."""
from datetime import datetime

from app.services.markdown_vault.frontmatter import (
    JOURNIV_SCHEMA_VERSION,
    format_utc_timestamp,
)

# Markdown Sync recognises its own README by this first line.
README_TITLE = "# Journiv Markdown vault"

README_TEMPLATE = """# Journiv Markdown vault

This folder was exported from Journiv. It holds your journal as plain
Markdown files, and you can open it as a vault in Obsidian or read it in
any text editor. Journiv still holds the original. Changes you make here
are not copied back into Journiv.

## Layout

- `Moments/YYYY/MM/`: one note per moment, named
  `{{date}}T{{time}}--{{title}}--{{id}}.md`. The note's `title` and `aliases`
  carry the current title.
- `People/`, `Tags/`, `Journals/`: one short note for each, linked from
  every moment that mentions it. In Obsidian, its backlinks list those
  moments.
- `Media/<moment id>/`: the photos, videos and audio of that moment, if they
  were included in the export.
- `Journiv.base`: a table and card view of your moments for Obsidian Bases.

Every note has `journiv_managed: true` in its frontmatter, so a later export
can recognise the files Journiv made.

## Privacy

These are ordinary files with no encryption of their own. Keep them as
safe as you keep your journal.

Format version: `journiv_schema` {schema_version}. Exported {generated_at}.
"""


def build_vault_readme(*, generated_at: datetime) -> str:
    return README_TEMPLATE.format(
        schema_version=JOURNIV_SCHEMA_VERSION,
        generated_at=format_utc_timestamp(generated_at),
    )
