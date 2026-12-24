import uuid
from datetime import date

from sqlalchemy import event
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine

from app import models as _models  # noqa: F401
from app.models.base import BaseModel
from app.models.enums import GoalFrequency, GoalLogSource, GoalLogStatus, GoalType
from app.models.goal import Goal, GoalLog
from app.models.moment import Moment
from app.models.moment_tag_link import MomentTagLink
from app.models.tag import Tag
from app.models.user import User
from app.services.export_service import ExportService


def _make_engine():
    return create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )


def _create_user(session: Session) -> User:
    user = User(
        email=f"vault-{uuid.uuid4().hex}@example.com",
        password="password123",
        name="Vault User",
    )
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def _create_moment(session: Session, user: User) -> Moment:
    moment = Moment(user_id=user.id)
    session.add(moment)
    session.commit()
    session.refresh(moment)
    return moment


def test_prefetch_groups_tags_and_goal_logs_by_moment():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)

    with Session(engine) as session:
        user = _create_user(session)
        moment_a = _create_moment(session, user)
        moment_b = _create_moment(session, user)

        tag_family = Tag(user_id=user.id, name="family")
        tag_travel = Tag(user_id=user.id, name="travel")
        session.add_all([tag_family, tag_travel])
        session.commit()
        session.refresh(tag_family)
        session.refresh(tag_travel)

        session.add(MomentTagLink(moment_id=moment_a.id, tag_id=tag_family.id))
        session.add(MomentTagLink(moment_id=moment_a.id, tag_id=tag_travel.id))
        session.commit()

        goal = Goal(
            user_id=user.id,
            title="Write daily",
            goal_type=GoalType.ACHIEVE,
            frequency=GoalFrequency.DAILY,
        )
        session.add(goal)
        session.commit()
        session.refresh(goal)

        session.add(
            GoalLog(
                goal_id=goal.id,
                user_id=user.id,
                logged_date=date(2026, 9, 11),
                period_start=date(2026, 9, 11),
                period_end=date(2026, 9, 11),
                status=GoalLogStatus.SUCCESS,
                source=GoalLogSource.AUTO,
                moment_id=moment_a.id,
            )
        )
        session.commit()

        service = ExportService(session)
        prefetch = service._build_tags_and_goals_prefetch([moment_a.id, moment_b.id], user.id)

        tag_names_a = sorted(t.name for t in prefetch["tags_by_moment"][moment_a.id])
        assert tag_names_a == ["family", "travel"]
        assert prefetch["tags_by_moment"][moment_b.id] == []

        goal_logs_a = prefetch["goal_logs_by_moment"][moment_a.id]
        assert len(goal_logs_a) == 1
        log, log_goal = goal_logs_a[0]
        assert log_goal.title == "Write daily"
        assert prefetch["goal_logs_by_moment"][moment_b.id] == []


def test_prefetch_empty_moment_list_returns_empty_maps():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        service = ExportService(session)
        prefetch = service._build_tags_and_goals_prefetch([], uuid.uuid4())
        assert prefetch == {"tags_by_moment": {}, "goal_logs_by_moment": {}}


def test_prefetch_query_count_is_constant_not_per_moment():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)

    with Session(engine) as session:
        user = _create_user(session)
        moments = [_create_moment(session, user) for _ in range(20)]
        tag = Tag(user_id=user.id, name="family")
        session.add(tag)
        session.commit()
        session.refresh(tag)
        for moment in moments:
            session.add(MomentTagLink(moment_id=moment.id, tag_id=tag.id))
        session.commit()

        service = ExportService(session)
        moment_ids = [m.id for m in moments]  # materialize before counting queries
        user_id = user.id

        queries = []

        def _count(conn, cursor, statement, parameters, context, executemany):
            queries.append(statement)

        event.listen(engine, "before_cursor_execute", _count)
        try:
            service._build_tags_and_goals_prefetch(moment_ids, user_id)
        finally:
            event.remove(engine, "before_cursor_execute", _count)

        # Two narrow queries (tags, goal logs) regardless of moment count.
        assert len(queries) == 2
