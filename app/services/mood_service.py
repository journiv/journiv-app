"""
Mood service for handling mood-related operations.
"""
import uuid
from datetime import date, timedelta
from typing import Any, Dict, List, Optional

from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import Session, col, func, select

from app.core.access import authored_moment_ids
from app.core.db_utils import normalize_uuid_list
from app.core.exceptions import (
    MoodAlreadyExistsError,
    MoodNotFoundError,
    ValidationError,
)
from app.core.logging_config import log_error
from app.core.time_utils import utc_now
from app.models.enums import MoodCategory
from app.models.moment import Moment
from app.models.mood import Mood
from app.models.mood_group import MoodGroup, MoodGroupLink


class MoodService:
    """Service class for mood operations."""

    def __init__(self, session: Session):
        self.session = session

    @staticmethod
    def _normalize_category(category: str) -> str:
        try:
            return MoodCategory(category.lower()).value
        except ValueError as exc:
            raise MoodNotFoundError(f"Invalid mood category '{category}'") from exc

    @staticmethod
    def _ensure_unique_ids(ids: List[uuid.UUID], *, label: str) -> None:
        if len(ids) != len(set(ids)):
            raise ValidationError(f"Duplicate {label} IDs are not allowed")

    @staticmethod
    def _category_from_score(score: int) -> str:
        if score >= 4:
            return MoodCategory.POSITIVE.value
        if score <= 2:
            return MoodCategory.NEGATIVE.value
        return MoodCategory.NEUTRAL.value

    def _generate_unique_key(self, user_id: uuid.UUID, name: str) -> str:
        from app.utils.keys import generate_stable_key

        base_key = generate_stable_key("mood", name).replace("mood_", "", 1) or "mood"
        base_key = base_key[:50]
        candidate = base_key
        suffix = 2
        while self.session.exec(
            select(Mood.id).where(
                col(Mood.user_id) == user_id,
                col(Mood.key) == candidate,
            )
        ).first():
            suffix_value = f"-{suffix}"
            max_base_len = max(1, 50 - len(suffix_value))
            candidate = f"{base_key[:max_base_len]}{suffix_value}"
            suffix += 1
        return candidate

    def _ensure_default_group_link(self, user_id: uuid.UUID, mood: Mood) -> None:
        core_group = self.session.exec(
            select(MoodGroup).where(
                col(MoodGroup.user_id) == user_id,
                col(MoodGroup.stable_key) == "moodgroup_core_moods",
            )
        ).first()
        if not core_group:
            return
        existing_link = self.session.exec(
            select(MoodGroupLink).where(
                col(MoodGroupLink.mood_group_id) == core_group.id,
                col(MoodGroupLink.mood_id) == mood.id,
            )
        ).first()
        if existing_link:
            if existing_link.position != mood.position:
                existing_link.position = mood.position
            return
        self.session.add(
            MoodGroupLink(
                mood_group_id=core_group.id,
                mood_id=mood.id,
                position=mood.position,
            )
        )

    def _commit(self) -> None:
        try:
            self.session.commit()
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

    @staticmethod
    def _strip_none_values(payload: Dict[str, Any]) -> Dict[str, Any]:
        """Remove top-level keys with None values for map-value API compatibility."""
        return {key: value for key, value in payload.items() if value is not None}

    def get_moods_for_user(
        self,
        user_id: uuid.UUID,
        category: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Get moods visible to a user, optionally filtered."""
        normalized_category = self._normalize_category(category) if category else None
        statement = select(Mood).where(
            col(Mood.is_active).is_(True),
            col(Mood.user_id) == user_id,
        )
        if normalized_category:
            statement = statement.where(col(Mood.category) == normalized_category)

        statement = statement.order_by(
            col(Mood.position).asc(),
            col(Mood.name).asc(),
        )
        rows = list(self.session.exec(statement))
        moods: List[Dict[str, Any]] = []
        for mood in rows:
            moods.append(
                {
                    "id": mood.id,
                    "name": mood.name,
                    "key": mood.key,
                    "icon": mood.icon,
                    "color_value": mood.color_value,
                    "category": mood.category,
                    "score": mood.score,
                    "position": mood.position,
                    "is_active": mood.is_active,
                    "user_id": mood.user_id,
                    "created_at": mood.created_at,
                    "updated_at": mood.updated_at,
                }
            )
        return moods

    def get_mood_by_id(self, mood_id: uuid.UUID) -> Optional[Mood]:
        """Get a mood by ID."""
        statement = select(Mood).where(Mood.id == mood_id)
        return self.session.exec(statement).first()

    def create_user_mood(self, user_id: uuid.UUID, data: Dict[str, Any]) -> Mood:
        """Create a user-defined mood."""
        name = data.get("name", "").strip()
        if not name:
            raise ValidationError("Mood name cannot be empty")

        score_raw = data.get("score", 3)
        try:
            score = int(score_raw) if score_raw is not None else 3
        except (TypeError, ValueError) as exc:
            raise ValidationError("Mood score must be between 1 and 5") from exc
        if score < 1 or score > 5:
            raise ValidationError("Mood score must be between 1 and 5")
        category = self._category_from_score(score)
        position = data.get("position")
        if position is None:
            max_position = self.session.exec(
                select(func.coalesce(func.max(Mood.position), 0)).where(
                    col(Mood.user_id) == user_id
                )
            ).one()
            position = int(max_position) + 10
        else:
            try:
                position = int(position)
            except (TypeError, ValueError) as exc:
                raise ValidationError("position must be an integer") from exc
            if position < 0:
                raise ValidationError("position must be a non-negative integer")

        existing = self.session.exec(
            select(Mood).where(
                Mood.user_id == user_id,
                func.lower(Mood.name) == name.lower(),
            )
        ).first()
        if existing:
            if existing.is_active:
                raise MoodAlreadyExistsError("Mood name already exists")

            existing.icon = data.get("icon")
            existing.color_value = data.get("color_value")
            existing.score = score
            existing.category = category
            existing.position = position
            existing.is_active = True
            existing.updated_at = utc_now()
            self.session.flush()
            self._ensure_default_group_link(user_id, existing)
            self._commit()
            self.session.refresh(existing)
            return existing

        key = self._generate_unique_key(user_id, name)
        mood = Mood(
            name=name,
            key=key,
            icon=data.get("icon"),
            color_value=data.get("color_value"),
            score=score,
            category=category,
            position=position,
            user_id=user_id,
            is_active=True,
        )
        self.session.add(mood)
        self.session.flush()
        self._ensure_default_group_link(user_id, mood)
        self._commit()
        self.session.refresh(mood)
        return mood

    def update_user_mood(self, user_id: uuid.UUID, mood: Mood, data: Dict[str, Any]) -> Mood:
        """Update a user-defined mood.

        Only the fields in data change. Colour and icon are optional, so None
        clears them; for the other fields None means unchanged.
        """
        if mood.user_id != user_id:
            raise MoodNotFoundError("Mood not found")

        if "name" in data and data["name"] is not None:
            name = data["name"].strip()
            if not name:
                raise ValidationError("Mood name cannot be empty")
            duplicate = self.session.exec(
                select(Mood).where(
                    Mood.user_id == user_id,
                    func.lower(Mood.name) == name.lower(),
                    Mood.id != mood.id,
                )
            ).first()
            if duplicate:
                raise MoodAlreadyExistsError("Mood name already exists")
            mood.name = name

        if "icon" in data:
            mood.icon = data["icon"]
        if "color_value" in data:
            color_value = data["color_value"]
            try:
                mood.color_value = None if color_value is None else int(color_value)
            except (TypeError, ValueError) as exc:
                raise ValidationError("color_value must be an integer") from exc
        if "score" in data and data["score"] is not None:
            try:
                score = int(data["score"])
            except (TypeError, ValueError) as exc:
                raise ValidationError("Mood score must be between 1 and 5") from exc
            if score < 1 or score > 5:
                raise ValidationError("Mood score must be between 1 and 5")
            mood.score = score
            mood.category = self._category_from_score(score)
        if "position" in data and data["position"] is not None:
            try:
                mood.position = int(data["position"])
            except (TypeError, ValueError) as exc:
                raise ValidationError("position must be an integer") from exc
            if mood.position < 0:
                raise ValidationError("position must be a non-negative integer")
        if "is_active" in data and data["is_active"] is not None:
            is_active = data["is_active"]
            if not isinstance(is_active, bool):
                raise ValidationError("is_active must be a boolean")
            mood.is_active = is_active

        mood.updated_at = utc_now()
        self.session.flush()
        self._commit()
        self.session.refresh(mood)
        return mood

    def delete_user_mood(self, user_id: uuid.UUID, mood: Mood) -> None:
        """Soft delete a user-defined mood."""
        if mood.user_id != user_id:
            raise MoodNotFoundError("Mood not found")
        mood.is_active = False
        mood.updated_at = utc_now()
        self._commit()

    def reorder_moods(self, user_id: uuid.UUID, mood_ids: List[uuid.UUID]) -> None:
        """Persist mood ordering directly on mood.position."""
        if not mood_ids:
            return
        self._ensure_unique_ids(mood_ids, label="mood")

        allowed = set(
            self.session.exec(
                select(Mood.id).where(
                    col(Mood.is_active).is_(True),
                    col(Mood.user_id) == user_id,
                )
            ).all()
        )
        missing = [mood_id for mood_id in mood_ids if mood_id not in allowed]
        if missing:
            raise MoodNotFoundError("One or more moods not found")

        mood_map = {
            mood.id: mood
            for mood in self.session.exec(
                select(Mood).where(
                    col(Mood.user_id) == user_id,
                    col(Mood.id).in_(normalize_uuid_list(mood_ids)),
                    col(Mood.is_active).is_(True),
                )
            ).all()
        }
        core_group = self.session.exec(
            select(MoodGroup).where(
                col(MoodGroup.user_id) == user_id,
                col(MoodGroup.stable_key) == "moodgroup_core_moods",
            )
        ).first()
        core_group_link_map: dict[uuid.UUID, MoodGroupLink] = {}
        if core_group:
            core_group_links = self.session.exec(
                select(MoodGroupLink).where(
                    col(MoodGroupLink.mood_group_id) == core_group.id,
                    col(MoodGroupLink.mood_id).in_(normalize_uuid_list(mood_ids)),
                )
            ).all()
            core_group_link_map = {link.mood_id: link for link in core_group_links}

        for index, mood_id in enumerate(mood_ids):
            mood = mood_map.get(mood_id)
            if mood is None:
                continue
            now = utc_now()
            mood.position = index
            mood.updated_at = now
            core_link = core_group_link_map.get(mood_id)
            if core_link is not None:
                core_link.position = index
                core_link.updated_at = now

        self._commit()

    def get_mood_statistics(
        self,
        user_id: uuid.UUID,
        start_date: Optional[date] = None,
        end_date: Optional[date] = None,
    ) -> Dict[str, Any]:
        """Get mood statistics for a user based on moments.

        A moment's mood is its ``primary_mood_id`` — the value the journal
        editor and the metadata popover write. The Daylio-style multi-mood
        ``moment_mood_activity`` link rows are a secondary path that ordinary
        journaling never creates, so counting them here (as this once did) left
        the statistics empty for every editor-only user. This now reads
        ``primary_mood_id`` like ``get_mood_streak`` and the writing-pattern
        analytics do; one mood per moment keeps ``total_logs`` equal to the
        number of mood-tagged moments and the distribution denominator honest.
        """
        if not end_date:
            end_date = utc_now().date()
        if not start_date:
            start_date = end_date - timedelta(days=30)

        mood_counts = list(
            self.session.exec(
                select(
                    Mood.name,
                    Mood.category,
                    func.count(Moment.id).label("count"),
                )
                .select_from(Moment)
                .join(Mood, Mood.id == Moment.primary_mood_id)
                .where(
                    col(Moment.id).in_(authored_moment_ids(user_id)),
                    col(Moment.primary_mood_id).is_not(None),
                    col(Mood.is_active).is_(True),
                    col(Moment.logged_date_tz) >= start_date,
                    col(Moment.logged_date_tz) <= end_date,
                )
                .group_by(Mood.name, Mood.category)
                .order_by(func.count(Moment.id).desc())
            )
        )

        daily_moods = list(
            self.session.exec(
                select(
                    col(Moment.logged_date_tz).label("date"),
                    Mood.category,
                    func.count(Moment.id).label("count"),
                )
                .select_from(Moment)
                .join(Mood, Mood.id == Moment.primary_mood_id)
                .where(
                    col(Moment.id).in_(authored_moment_ids(user_id)),
                    col(Moment.primary_mood_id).is_not(None),
                    col(Mood.is_active).is_(True),
                    col(Moment.logged_date_tz) >= start_date,
                    col(Moment.logged_date_tz) <= end_date,
                )
                .group_by(col(Moment.logged_date_tz), Mood.category)
                .order_by(col(Moment.logged_date_tz))
            )
        )

        most_frequent = mood_counts[0] if mood_counts else None
        total_logs = sum(count.count for count in mood_counts) if mood_counts else 0
        mood_distribution: Dict[str, int] = {}
        for mood_count in mood_counts:
            mood_distribution[mood_count.category] = (
                mood_distribution.get(mood_count.category, 0) + mood_count.count
            )
        if total_logs > 0:
            for category in mood_distribution:
                mood_distribution[category] = round(
                    (mood_distribution[category] / total_logs) * 100, 2
                )

        return self._strip_none_values({
            "total_logs": total_logs,
            "date_range": {
                "start_date": start_date.isoformat(),
                "end_date": end_date.isoformat(),
            },
            "mood_distribution": mood_distribution,
            "most_frequent_mood": {
                "name": most_frequent.name,
                "category": most_frequent.category,
                "count": most_frequent.count,
            }
            if most_frequent
            else None,
            "mood_counts": [
                {
                    "mood": count.name,
                    "category": count.category,
                    "count": count.count,
                }
                for count in mood_counts
            ],
            "daily_trends": [
                {
                    "date": str(trend.date),
                    "category": trend.category,
                    "count": trend.count,
                }
                for trend in daily_moods
            ],
        })

    def get_mood_streak(self, user_id: uuid.UUID) -> Dict[str, Any]:
        """Get current mood logging streak for a user based on moments."""
        mood_dates = list(
            self.session.exec(
                select(col(Moment.logged_date_tz))
                .where(
                    col(Moment.id).in_(authored_moment_ids(user_id)),
                    col(Moment.primary_mood_id).is_not(None),
                )
                .group_by(col(Moment.logged_date_tz))
                .order_by(col(Moment.logged_date_tz).desc())
            )
        )

        if not mood_dates:
            return self._strip_none_values({
                "current_streak": 0,
                "total_days_logged": 0,
                "last_logged_date": None,
            })

        latest_date = mood_dates[0]
        today = utc_now().date()
        if latest_date < (today - timedelta(days=1)):
            return {
                "current_streak": 0,
                "total_days_logged": len(mood_dates),
                "last_logged_date": latest_date,
            }

        current_streak = 1
        expected_date = latest_date
        for i in range(1, len(mood_dates)):
            expected_date = expected_date - timedelta(days=1)
            if mood_dates[i] == expected_date:
                current_streak += 1
            else:
                break

        return self._strip_none_values({
            "current_streak": current_streak,
            "total_days_logged": len(mood_dates),
            "last_logged_date": latest_date,
        })
