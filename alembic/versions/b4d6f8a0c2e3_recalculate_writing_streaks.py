"""Recalculate writing streaks from the entries.

Imports used to leave the streak out, so people who imported their journal had
no streak, and it started again from 1 with their next entry. Imports now
recalculate it; this repairs the streaks they left wrong before that.

Revision ID: b4d6f8a0c2e3
Revises: a3c5e7f9b1d2
Create Date: 2026-12-13
"""

import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "b4d6f8a0c2e3"
down_revision = "a3c5e7f9b1d2"
branch_labels = None
depends_on = None

user = sa.table("user", sa.column("id", sa.Uuid()))
moment = sa.table("moment", sa.column("id", sa.Uuid()), sa.column("logged_date_tz", sa.Date()))
entry = sa.table(
    "entry",
    sa.column("user_id", sa.Uuid()),
    sa.column("moment_id", sa.Uuid()),
    sa.column("created_at", sa.DateTime()),
    sa.column("word_count", sa.Integer()),
    sa.column("is_draft", sa.Boolean()),
)
writing_streak = sa.table(
    "writing_streak",
    sa.column("id", sa.Uuid()),
    sa.column("created_at", sa.DateTime(timezone=True)),
    sa.column("updated_at", sa.DateTime(timezone=True)),
    sa.column("user_id", sa.Uuid()),
    sa.column("current_streak", sa.Integer()),
    sa.column("longest_streak", sa.Integer()),
    sa.column("last_entry_date", sa.Date()),
    sa.column("streak_start_date", sa.Date()),
    sa.column("total_entries", sa.Integer()),
    sa.column("total_words", sa.Integer()),
    sa.column("average_words_per_entry", sa.Float()),
)


def _streak(days: set[date]) -> dict:
    """The same rules as AnalyticsService: a streak is a run of days with entries."""
    if not days:
        return {
            "current_streak": 0,
            "longest_streak": 0,
            "last_entry_date": None,
            "streak_start_date": None,
        }

    run = longest = 0
    previous = start = None
    for day in sorted(days):
        if previous is None or day - previous != timedelta(days=1):
            run, start = 0, day
        run += 1
        longest = max(longest, run)
        previous = day
    return {
        "current_streak": run,
        "longest_streak": longest,
        "last_entry_date": previous,
        "streak_start_date": start,
    }


def upgrade() -> None:
    bind = op.get_bind()
    published = sa.and_(
        entry.c.is_draft.is_(False), entry.c.user_id.in_(sa.select(user.c.id))
    )

    totals = {
        row.user_id: (int(row.entries), int(row.words))
        for row in bind.execute(
            sa.select(
                entry.c.user_id,
                sa.func.count().label("entries"),
                sa.func.coalesce(sa.func.sum(entry.c.word_count), 0).label("words"),
            )
            .where(published)
            .group_by(entry.c.user_id)
        )
    }

    days = defaultdict(set)
    # Read as text: a date and a timestamp then both start with YYYY-MM-DD
    logged = sa.func.coalesce(
        sa.cast(moment.c.logged_date_tz, sa.String()), sa.cast(entry.c.created_at, sa.String())
    )
    for user_id, value in bind.execute(
        sa.select(entry.c.user_id, sa.func.substr(logged, 1, 10))
        .select_from(entry.outerjoin(moment, entry.c.moment_id == moment.c.id))
        .where(published)
        .distinct()
    ):
        days[user_id].add(date.fromisoformat(value))

    current = {row.user_id: row for row in bind.execute(sa.select(writing_streak))}

    for user_id in totals.keys() | current.keys():
        entries, words = totals.get(user_id, (0, 0))
        values = _streak(days[user_id]) | {
            "total_entries": entries,
            "total_words": words,
            "average_words_per_entry": words / entries if entries else 0.0,
        }
        row = current.get(user_id)
        now = datetime.now(timezone.utc)
        if row is None:
            bind.execute(
                writing_streak.insert().values(
                    id=uuid.uuid4(), user_id=user_id, created_at=now, updated_at=now, **values
                )
            )
        elif any(getattr(row, name) != value for name, value in values.items()):
            bind.execute(
                writing_streak.update()
                .where(writing_streak.c.user_id == user_id)
                .values(updated_at=now, **values)
            )


def downgrade() -> None:
    # A data repair: the previous, wrong streaks are not worth restoring.
    pass
