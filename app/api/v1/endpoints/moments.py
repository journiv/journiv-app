"""
Moment endpoints.
"""
import uuid
from datetime import date, datetime
from typing import Annotated, Iterable, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from sqlmodel import Session, col, select

from app.api.dependencies import get_current_user, get_session
from app.api.v1.builders.people import concurrent_modification_response, user_summaries
from app.core.access import AccessError
from app.core.db_utils import normalize_uuid_list
from app.core.exceptions import (
    ConcurrentModificationError,
    EntryNotFoundError,
    JournalNotFoundError,
    TagNotFoundError,
    ValidationError,
)
from app.core.logging_config import log_error, log_warning
from app.integrations.schemas import MomentImmichPeopleSuggestionsResponse
from app.models.enums import GoalLogStatus
from app.models.goal import Goal, GoalLog
from app.models.moment import Moment, MomentMoodActivity
from app.models.mood import Mood
from app.models.user import User
from app.schemas.activity import ActivityResponse
from app.schemas.entry import EntryPreviewResponse, MomentMediaResponse
from app.schemas.moment import (
    MemoriesFilter,
    MomentCalendarItem,
    MomentCompletedGoalResponse,
    MomentCreate,
    MomentMediaThumbnail,
    MomentMemoriesResponse,
    MomentMoodActivityResponse,
    MomentPageResponse,
    MomentResponse,
    MomentUpdate,
    PeopleMatch,
)
from app.schemas.mood import MoodResponse
from app.schemas.person import (
    MomentPeopleReplaceRequest,
    PersonResponse,
    PersonSummaryResponse,
)
from app.schemas.tag import TagResponse
from app.services.immich_face_service import ImmichFaceService
from app.services.media_service import MediaService
from app.services.moment_lookup import MomentNotFoundError, get_visible_moment
from app.services.moment_service import MomentService
from app.services.person_service import PersonService
from app.services.tag_service import TagService

router = APIRouter(prefix="/moments", tags=["moments"])

def _require_logged_date_tz(moment: Moment) -> date:
    if moment.logged_date_tz is None:
        raise ValueError("Moment logged_date_tz is missing")
    return moment.logged_date_tz


def _build_mood_activity_response(
    link: MomentMoodActivity,
    *,
    is_mine: bool = True,
) -> MomentMoodActivityResponse:
    mood_response = None
    if link.mood:
        mood_response = MoodResponse.model_validate(link.mood)
    return MomentMoodActivityResponse(
        id=link.id,
        mood=mood_response,
        activity=ActivityResponse.model_validate(link.activity) if link.activity else None,
        created_at=link.created_at,
        updated_at=link.updated_at,
        is_mine=is_mine,
    )


def _moment_tags(moment: Moment, current_user: User) -> List[TagResponse]:
    """The author's tags. On another member's moment they're marked not mine."""
    is_mine = moment.user_id == current_user.id
    return [
        TagResponse.model_validate(tag).model_copy(
            # How often they use a tag elsewhere stays with the author
            update={"is_mine": True} if is_mine else {"is_mine": False, "usage_count": 0}
        )
        for tag in (moment.tags or [])
        if tag.user_id == moment.user_id
    ]


def _moment_people(moment: Moment, current_user: User) -> List[PersonSummaryResponse]:
    """The author's people, as _moment_tags, without their photos on another
    member's moment: sharing a journal doesn't share pictures of faces."""
    is_mine = moment.user_id == current_user.id
    return [
        PersonSummaryResponse(
            id=person.id,
            name=person.name,
            nickname=person.nickname,
            profile_image_url=PersonService.build_profile_image_url(person) if is_mine else None,
            is_mine=is_mine,
        )
        for person in (moment.people or [])
        if person.user_id == moment.user_id and person.archived_at is None
    ]


def _foreign_primary_moods(
    session: Session, moments: Iterable[Moment], current_user: User
) -> dict[uuid.UUID, MoodResponse]:
    """The primary moods of other members' moments, by mood ID."""
    ids = {
        moment.primary_mood_id
        for moment in moments
        if moment.primary_mood_id and moment.user_id != current_user.id
    }
    if not ids:
        return {}
    moods = session.exec(select(Mood).where(col(Mood.id).in_(ids))).all()
    return {mood.id: MoodResponse.model_validate(mood) for mood in moods}


def _build_moment_response(
    session: Session,
    moment: Moment,
    current_user: User,
    *,
    media: List[MomentMediaThumbnail] | None = None,
    completed_goals: List[MomentCompletedGoalResponse] | None = None,
) -> MomentResponse:
    entry_preview = EntryPreviewResponse.model_validate(moment.entry) if moment.entry else None
    links = list(moment.mood_activity_links or [])

    is_mine = moment.user_id == current_user.id
    mood_activity = [_build_mood_activity_response(link, is_mine=is_mine) for link in links]
    tags = _moment_tags(moment, current_user)
    people = _moment_people(moment, current_user)
    authors = user_summaries(session, [moment.user_id])

    logged_date_tz = _require_logged_date_tz(moment)
    return MomentResponse(
        id=moment.id,
        user_id=moment.user_id,
        entry=entry_preview,
        primary_mood_id=moment.primary_mood_id,
        prompt_id=moment.prompt_id,
        logged_at_utc=moment.logged_at_utc,
        logged_date_tz=logged_date_tz,
        logged_timezone=moment.logged_timezone,
        note=moment.note,
        location_json=moment.location_json,
        latitude=moment.latitude,
        longitude=moment.longitude,
        weather_json=moment.weather_json,
        weather_summary=moment.weather_summary,
        is_pinned=moment.is_pinned,
        mood_activity=mood_activity,
        tags=tags,
        people=people,
        completed_goals=completed_goals or [],
        media_count=moment.media_count,
        media=media or [],
        created_at=moment.created_at,
        updated_at=moment.updated_at,
        author=authors.get(moment.user_id),
        can_edit=is_mine,
        primary_mood=_foreign_primary_moods(session, [moment], current_user).get(
            moment.primary_mood_id
        ) if moment.primary_mood_id else None,
    )


def _load_completed_goals_map(
    session: Session,
    user_id: uuid.UUID,
    moment_ids: Iterable[uuid.UUID],
) -> dict[uuid.UUID, List[MomentCompletedGoalResponse]]:
    unique_ids = list({moment_id for moment_id in moment_ids if moment_id})
    if not unique_ids:
        return {}
    rows = session.exec(
        select(GoalLog, Goal)
        .join(Goal, col(Goal.id) == col(GoalLog.goal_id))
        .where(
            GoalLog.user_id == user_id,
            col(GoalLog.moment_id).in_(normalize_uuid_list(unique_ids)),
            GoalLog.status == GoalLogStatus.SUCCESS,
        )
        .order_by(col(Goal.position), col(Goal.title))
    ).all()
    results: dict[uuid.UUID, List[MomentCompletedGoalResponse]] = {
        moment_id: [] for moment_id in unique_ids
    }
    for goal_log, goal in rows:
        if goal_log.moment_id is None:
            continue
        results.setdefault(goal_log.moment_id, []).append(
            MomentCompletedGoalResponse(
                goal_id=goal.id,
                title=goal.title,
                icon=goal.icon,
                color_value=goal.color_value,
                status=goal_log.status,
                count=goal_log.count,
            )
        )
    return results


def _build_moment_responses(
    session: Session,
    moments: List[Moment],
    current_user: User,
    *,
    media_map: dict[uuid.UUID, List[MomentMediaThumbnail]] | None = None,
) -> List[MomentResponse]:
    if not moments:
        return []

    links: list[MomentMoodActivity] = []
    for moment in moments:
        links.extend(moment.mood_activity_links or [])

    responses: List[MomentResponse] = []
    authors = user_summaries(session, [moment.user_id for moment in moments])
    foreign_moods = _foreign_primary_moods(session, moments, current_user)
    completed_goals_map = _load_completed_goals_map(
        session,
        current_user.id,
        [moment.id for moment in moments],
    )
    for moment in moments:
        try:
            logged_date_tz = _require_logged_date_tz(moment)
        except ValueError as exc:
            log_warning(
                exc,
                message="Moment logged_date_tz missing; skipping moment in response",
                moment_id=str(moment.id),
            )
            continue
        responses.append(
            MomentResponse(
                id=moment.id,
                user_id=moment.user_id,
                entry=EntryPreviewResponse.model_validate(moment.entry) if moment.entry else None,
                primary_mood_id=moment.primary_mood_id,
                prompt_id=moment.prompt_id,
                logged_at_utc=moment.logged_at_utc,
                logged_date_tz=logged_date_tz,
                logged_timezone=moment.logged_timezone,
                note=moment.note,
                location_json=moment.location_json,
                latitude=moment.latitude,
                longitude=moment.longitude,
                weather_json=moment.weather_json,
                weather_summary=moment.weather_summary,
                is_pinned=moment.is_pinned,
                mood_activity=[
                    _build_mood_activity_response(
                        link, is_mine=moment.user_id == current_user.id
                    )
                    for link in (moment.mood_activity_links or [])
                ],
                tags=_moment_tags(moment, current_user),
                people=_moment_people(moment, current_user),
                completed_goals=completed_goals_map.get(moment.id, []),
                media_count=moment.media_count,
                media=(media_map or {}).get(moment.id, []),
                created_at=moment.created_at,
                updated_at=moment.updated_at,
                author=authors.get(moment.user_id),
                can_edit=moment.user_id == current_user.id,
                primary_mood=(
                    foreign_moods.get(moment.primary_mood_id)
                    if moment.primary_mood_id and moment.user_id != current_user.id
                    else None
                ),
            )
        )
    return responses


@router.post(
    "",
    response_model=MomentResponse,
    responses={
        400: {"description": "Invalid moment data"},
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive, or you can't write in the entry's journal"},
        404: {"description": "The entry's journal was not found"},
        409: {
            "description": (
                "`idempotent_moment_not_visible`: this key already created a "
                "Moment, in a journal you can no longer see"
            )
        },
        500: {"description": "Internal server error"},
    },
)
async def create_moment(
    moment_data: MomentCreate,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    response: Response,
    idempotency_key: Annotated[
        Optional[str],
        Header(
            alias="Idempotency-Key",
            min_length=1,
            max_length=128,
            pattern=r"^[A-Za-z0-9._:\-]+$",
            description=(
                "Makes a retried create safe: a repeat with the same key "
                "returns the Moment the first request created (200, header "
                "Idempotent-Replayed: true) instead of creating another. "
                "The key is kept with the Moment: once that Moment is "
                "deleted, a repeat creates a new one, so don't retry a "
                "create that already succeeded."
            ),
        ),
    ] = None,
):
    moment_service = MomentService(session)
    try:
        if idempotency_key is None:
            moment = moment_service.create_moment(current_user.id, moment_data)
        else:
            moment, replayed = moment_service.create_moment_idempotent(
                current_user.id, moment_data, idempotency_key
            )
            if replayed:
                response.headers["Idempotent-Replayed"] = "true"
        return _build_moment_response(
            session,
            moment,
            current_user,
            completed_goals=_load_completed_goals_map(session, current_user.id, [moment.id]).get(moment.id, []),
        )
    except AccessError:
        raise
    except JournalNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except (ValueError, ValidationError) as exc:
        log_error(exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.get(
    "/calendar",
    response_model=List[MomentCalendarItem],
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        500: {"description": "Internal server error"},
    },
)
async def get_moment_calendar(
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    start_date: Annotated[date | None, Query()] = None,
    end_date: Annotated[date | None, Query()] = None,
    journal_id: Annotated[uuid.UUID | None, Query()] = None,
    mood_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    person_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    people_match: Annotated[PeopleMatch | None, Query()] = None,
    tag_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    activity_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    goal_id: Annotated[uuid.UUID | None, Query()] = None,
):
    """Per-day summary for the calendar, narrowed by the same journal and
    entity-scope filters as ``GET /moments``."""
    moment_service = MomentService(session)
    try:
        moments = moment_service.get_calendar_summary(
            current_user.id,
            start_date,
            end_date,
            journal_id=journal_id,
            mood_ids=mood_ids or None,
            person_ids=person_ids or None,
            people_match=people_match or PeopleMatch.any,
            tag_ids=tag_ids or None,
            activity_ids=activity_ids or None,
            goal_id=goal_id,
        )
    except AccessError:
        raise
    except Exception as exc:
        log_error(exc, message="Error fetching moment calendar summary", user_id=str(current_user.id))
        raise HTTPException(status_code=500, detail="Internal server error") from exc

    # One bounded extra query: thumbnails for every moment in range, so each day
    # can preview a photo without the client making a second request per day.
    media_map: dict[uuid.UUID, list] = {}
    if moments:
        try:
            _, media_map = MediaService(session).get_moment_media_thumbnails(
                session, current_user.id, [moment.id for moment in moments]
            )
        except Exception as exc:  # noqa: BLE001 - thumbnails are best-effort
            log_warning(exc, message="Failed to load calendar thumbnails", user_id=str(current_user.id))

    summary: dict[date, MomentCalendarItem] = {}
    for moment in moments:
        try:
            logged_date_tz = _require_logged_date_tz(moment)
        except ValueError as exc:
            log_warning(
                exc,
                message="Moment logged_date_tz missing; skipping moment in calendar response",
                moment_id=str(moment.id),
            )
            continue
        # Moments arrive most-recent-first, so the first thumbnail seen for a day
        # is that day's most recent media.
        thumbnails = media_map.get(moment.id) or []
        thumbnail_url = next(
            (thumb.signed_thumbnail_url for thumb in thumbnails if thumb.signed_thumbnail_url),
            None,
        )
        # Only your own mood colours the day: another member's isn't in your list
        mood_id = moment.primary_mood_id if moment.user_id == current_user.id else None
        item = summary.get(logged_date_tz)
        if item:
            item.moment_count += 1
            if item.primary_mood_id is None and mood_id is not None:
                item.primary_mood_id = mood_id
            if item.thumbnail_url is None and thumbnail_url is not None:
                item.thumbnail_url = thumbnail_url
        else:
            summary[logged_date_tz] = MomentCalendarItem(
                logged_date_tz=logged_date_tz,
                primary_mood_id=mood_id,
                moment_count=1,
                thumbnail_url=thumbnail_url,
            )
    return list(summary.values())


@router.get(
    "/{moment_id}/media",
    response_model=List[MomentMediaResponse],
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        500: {"description": "Internal server error"},
    }
)
async def get_moment_media(
    moment_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)]
):
    """Get all media attached to a moment."""
    try:
        try:
            get_visible_moment(session, current_user.id, moment_id)
        except MomentNotFoundError:
            raise HTTPException(status_code=404, detail="Moment not found") from None

        media_service = MediaService(session)
        return media_service.get_signed_moment_media(
            session,
            current_user.id,
            moment_id,
        )
    except HTTPException:
        raise
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.get(
    "/{moment_id}/tags",
    response_model=List[TagResponse],
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        500: {"description": "Internal server error"},
    },
)
async def get_moment_tags(
    moment_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    tag_service = TagService(session)
    try:
        tags = tag_service.get_moment_tags(moment_id, current_user.id)
        return [
            TagResponse.model_validate(tag).model_copy(
                update={"is_mine": False, "usage_count": 0}
                if tag.user_id != current_user.id
                else {}
            )
            for tag in tags
        ]
    except AccessError:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.post(
    "/{moment_id}/tags",
    response_model=List[TagResponse],
    responses={
        400: {"description": "Invalid tag names or empty list"},
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        500: {"description": "Internal server error"},
    },
)
async def bulk_add_tags_to_moment(
    moment_id: uuid.UUID,
    tag_names: List[str],
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    if not tag_names:
        raise HTTPException(status_code=400, detail="Tag names list cannot be empty")

    tag_service = TagService(session)
    try:
        return tag_service.bulk_add_tags_to_moment(moment_id, tag_names, current_user.id)
    except AccessError:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.delete(
    "/{moment_id}/tags/{tag_id}",
    status_code=204,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment or tag not found"},
        500: {"description": "Internal server error"},
    },
)
async def remove_tag_from_moment(
    moment_id: uuid.UUID,
    tag_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    tag_service = TagService(session)
    try:
        tag_service.remove_tag_from_moment(moment_id, tag_id, current_user.id)
    except AccessError:
        raise
    except TagNotFoundError:
        raise HTTPException(status_code=404, detail="Tag not found") from None
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.get(
    "/{moment_id}/people",
    response_model=List[PersonResponse],
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        500: {"description": "Internal server error"},
    },
)
async def get_moment_people(
    moment_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    person_service = PersonService(session)
    try:
        return person_service.get_moment_people(moment_id, current_user.id)
    except AccessError:
        raise
    except MomentNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.put(
    "/{moment_id}/people",
    response_model=List[PersonResponse],
    responses={
        400: {"description": "Invalid people payload"},
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        500: {"description": "Internal server error"},
    },
)
async def replace_moment_people(
    moment_id: uuid.UUID,
    payload: MomentPeopleReplaceRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    person_service = PersonService(session)
    try:
        return person_service.replace_moment_people(
            moment_id=moment_id,
            person_ids=payload.person_ids,
            user_id=current_user.id,
        )
    except AccessError:
        raise
    except MomentNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.delete(
    "/{moment_id}/people/{person_id}",
    status_code=204,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment or person not found"},
        500: {"description": "Internal server error"},
    },
)
async def remove_person_from_moment(
    moment_id: uuid.UUID,
    person_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    person_service = PersonService(session)
    try:
        person_service.remove_person_from_moment(
            moment_id=moment_id,
            person_id=person_id,
            user_id=current_user.id,
        )
    except AccessError:
        raise
    except MomentNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.post(
    "/{moment_id}/people/suggestions/immich",
    response_model=MomentImmichPeopleSuggestionsResponse,
    responses={
        400: {"description": "Immich integration not connected or invalid request"},
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        500: {"description": "Internal server error"},
    },
)
async def get_immich_people_suggestions(
    moment_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    service = ImmichFaceService(session)
    try:
        return await service.get_moment_suggestions(current_user.id, moment_id)
    except AccessError:
        raise
    except ValueError as exc:
        message = str(exc)
        if message == "Moment not found":
            raise HTTPException(status_code=404, detail=message) from None
        raise HTTPException(status_code=400, detail=message) from None
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.get(
    "/memories",
    response_model=MomentMemoriesResponse,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        500: {"description": "Internal server error"},
    },
)
async def get_memories(
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    limit: Annotated[int, Query(ge=1, le=100)] = 10,
    memories_filter: Annotated[MemoriesFilter | None, Query(alias="filter")] = None,
    include_media: Annotated[str | None, Query()] = "thumbnails",
):
    requested_filter = memories_filter or MemoriesFilter.auto
    if include_media not in (None, "thumbnails"):
        raise HTTPException(status_code=400, detail="include_media must be 'thumbnails' when provided")
    moment_service = MomentService(session)
    try:
        moments, applied_filter = moment_service.get_memories(
            current_user.id,
            limit=limit,
            memories_filter=requested_filter,
        )
    except AccessError:
        raise
    except Exception as exc:
        log_error(exc, message="Error fetching memories", user_id=str(current_user.id))
        raise HTTPException(status_code=500, detail="Internal server error") from exc

    media_map: dict[uuid.UUID, List[MomentMediaThumbnail]] = {}
    if include_media == "thumbnails" and moments:
        moment_ids = [moment.id for moment in moments]
        media_service = MediaService(session)
        _, media_map = media_service.get_moment_media_thumbnails(
            session,
            current_user.id,
            moment_ids,
        )
    items = _build_moment_responses(
        session,
        moments,
        current_user,
        media_map=media_map if include_media == "thumbnails" else None,
    )
    return MomentMemoriesResponse(
        items=items,
        requested_filter=requested_filter,
        applied_filter=applied_filter,
    )


@router.get(
    "/memories/days",
    response_model=List[date],
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
    },
)
def get_memory_days(
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    days: Annotated[int, Query(ge=1, le=60)] = 30,
    start: Annotated[
        Optional[date],
        Query(description="First day; today in the user's timezone if left out"),
    ] = None,
):
    """The days from `start` on for which ``/memories?filter=last_years`` will have
    an entry. The mobile app schedules its notifications with it."""
    return MomentService(session).get_memory_days(
        current_user.id, days=days, start=start
    )


@router.get(
    "/{moment_id}",
    response_model=MomentResponse,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        500: {"description": "Internal server error"},
    },
)
async def get_moment(
    moment_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    moment_service = MomentService(session)
    try:
        moment = moment_service.get_moment(current_user.id, moment_id)
        # For single moment retrieval, include media thumbnails.
        media_service = MediaService(session)
        _, media_map = media_service.get_moment_media_thumbnails(
            session,
            current_user.id,
            [moment.id],
        )

        return _build_moment_response(
            session,
            moment,
            current_user,
            media=media_map.get(moment.id, []),
            completed_goals=_load_completed_goals_map(session, current_user.id, [moment.id]).get(moment.id, []),
        )
    except AccessError:
        raise
    except MomentNotFoundError:
        raise HTTPException(status_code=404, detail="Moment not found") from None
    except (ValueError, ValidationError) as exc:
        log_error(exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.put(
    "/{moment_id}",
    response_model=MomentResponse,
    responses={
        400: {"description": "Invalid moment data"},
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        409: {
            "description": (
                "The entry changed since `entry_update.expected_updated_at`; "
                "saving would discard that other edit. The body adds "
                "`current_updated_at` and `last_edited_by`"
            )
        },
        500: {"description": "Internal server error"},
    },
)
async def update_moment(
    moment_id: uuid.UUID,
    moment_data: MomentUpdate,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    moment_service = MomentService(session)
    try:
        moment = moment_service.update_moment(moment_id, current_user.id, moment_data)
        return _build_moment_response(
            session,
            moment,
            current_user,
            completed_goals=_load_completed_goals_map(session, current_user.id, [moment.id]).get(moment.id, []),
        )
    except AccessError:
        raise
    except MomentNotFoundError:
        raise HTTPException(status_code=404, detail="Moment not found") from None
    except (EntryNotFoundError, JournalNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except ConcurrentModificationError as exc:
        return concurrent_modification_response(session, exc)
    except (ValueError, ValidationError) as exc:
        log_error(exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.delete(
    "/{moment_id}",
    status_code=204,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        404: {"description": "Moment not found"},
        500: {"description": "Internal server error"},
    },
)
async def delete_moment(
    moment_id: uuid.UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    moment_service = MomentService(session)
    try:
        moment_service.delete_moment(moment_id, current_user.id)
    except AccessError:
        raise
    except (MomentNotFoundError, JournalNotFoundError):
        raise HTTPException(status_code=404, detail="Moment not found") from None
    except Exception as exc:
        log_error(exc)
        raise HTTPException(status_code=500, detail="Internal server error") from exc


@router.get(
    "",
    response_model=MomentPageResponse,
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "Account inactive"},
        500: {"description": "Internal server error"},
    },
)
async def get_moments(
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    cursor_logged_at_utc: Annotated[datetime | None, Query()] = None,
    cursor_id: Annotated[uuid.UUID | None, Query()] = None,
    start_date: Annotated[date | None, Query()] = None,
    end_date: Annotated[date | None, Query()] = None,
    include_media: Annotated[str | None, Query()] = None,
    journal_id: Annotated[uuid.UUID | None, Query()] = None,
    mood_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    person_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    people_match: Annotated[PeopleMatch | None, Query()] = None,
    tag_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    activity_ids: List[uuid.UUID] = Query(default_factory=list),  # noqa: B008
    goal_id: Annotated[uuid.UUID | None, Query()] = None,
    search: Annotated[str | None, Query()] = None,
    include_drafts: Annotated[bool, Query()] = False,
    include_empty: Annotated[bool, Query()] = False,
    favorites_only: Annotated[bool, Query()] = False,
):
    if (cursor_logged_at_utc is None) ^ (cursor_id is None):
        raise HTTPException(
            status_code=400,
            detail="cursor_logged_at_utc and cursor_id must be provided together",
        )
    if include_media not in (None, "thumbnails"):
        raise HTTPException(status_code=400, detail="include_media must be 'thumbnails' when provided")
    moment_service = MomentService(session)
    moments, next_cursor_logged_at_utc, next_cursor_id = moment_service.get_moments(
        current_user.id,
        limit=limit,
        cursor_logged_at_utc=cursor_logged_at_utc,
        cursor_id=cursor_id,
        start_date=start_date,
        end_date=end_date,
        journal_id=journal_id,
        mood_ids=mood_ids if mood_ids else None,
        person_ids=person_ids if person_ids else None,
        people_match=people_match or PeopleMatch.any,
        tag_ids=tag_ids if tag_ids else None,
        activity_ids=activity_ids if activity_ids else None,
        goal_id=goal_id,
        search=search,
        include_drafts=include_drafts,
        include_empty=include_empty,
        favorites_only=favorites_only,
    )

    media_map: dict[uuid.UUID, List[MomentMediaThumbnail]] = {}
    if include_media == "thumbnails" and moments:
        moment_ids = [moment.id for moment in moments]
        media_service = MediaService(session)
        _, media_map = media_service.get_moment_media_thumbnails(
            session,
            current_user.id,
            moment_ids,
        )

    items = _build_moment_responses(
        session,
        moments,
        current_user,
        media_map=media_map if include_media == "thumbnails" else None,
    )
    return MomentPageResponse(
        items=items,
        next_cursor_logged_at_utc=next_cursor_logged_at_utc,
        next_cursor_id=next_cursor_id,
    )
