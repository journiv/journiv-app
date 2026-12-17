"""
Database configuration and session management with dual database support.
Supports SQLite (default) and PostgreSQL (optional override).
"""
import asyncio
import json
import logging
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import event
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.config import PROJECT_ROOT, settings
from app.core.logging_config import _sanitize_data
from app.middleware.request_logging import request_id_ctx, request_path_ctx

logger = logging.getLogger(__name__)

# Get effective database URL and type
database_url = settings.effective_database_url
database_type = settings.database_type


safe_database_url = _sanitize_data(database_url)

logger.info(f"Using {database_type} database: {safe_database_url}")

# Database-specific engine configuration
if database_type == "sqlite":
    # SQLite-specific optimizations
    url = make_url(database_url)
    is_sqlite_memory = url.database in (None, "", ":memory:")

    engine_kwargs = {
        "echo": False,
        "connect_args": {"check_same_thread": False},
        "poolclass": StaticPool if is_sqlite_memory else None,
    }
    if not is_sqlite_memory:
        engine_kwargs["max_overflow"] = -1  # Never block; see get_session()

    engine = create_engine(database_url, **engine_kwargs)
    logger.info(f"Configured SQLite engine ({'in-memory' if is_sqlite_memory else 'file-based'})")

    @event.listens_for(engine, "connect")
    def set_sqlite_pragma(dbapi_connection, connection_record):
        """Set SQLite-specific pragma settings for optimal performance."""
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        if not is_sqlite_memory:
            cursor.execute("PRAGMA journal_mode=WAL")  # Better concurrency
            cursor.execute("PRAGMA synchronous=NORMAL")  # Balance safety/performance
            # Wait (up to 5s) for a competing writer/checkpoint instead of failing
            # immediately with "database is locked" — matters when the API and the
            # Celery workers share one SQLite file.
            cursor.execute("PRAGMA busy_timeout=5000")
        cursor.execute("PRAGMA cache_size=10000")  # Increase cache
        cursor.execute("PRAGMA temp_store=MEMORY")  # Use memory for temp tables
        cursor.close()

elif database_type in {"postgres", "postgresql"}:
    # PostgreSQL-specific optimizations
    engine_kwargs = {
        "echo": False,
        "pool_pre_ping": True,
        "pool_size": 20,
        "max_overflow": -1,  # Never block; see get_session()
        "pool_recycle": 3600,  # Recycle connections every hour
    }

    engine = create_engine(database_url, **engine_kwargs)
    logger.info("Configured PostgreSQL engine with connection pooling")

else:
    # Fallback for other database types
    engine_kwargs = {
        "echo": False,
        "pool_pre_ping": True,
    }
    engine = create_engine(database_url, **engine_kwargs)
    logger.warning(
        f"Using unsupported database type '{database_type}'. "
        "Install the appropriate DB driver for production use."
    )


def create_db_and_tables():
    """Create database tables using Alembic migrations."""
    import os

    # Skip migrations by default in production (migrations run by entrypoint script)
    # Set SKIP_DB_INIT=false to enable migrations in workers (e.g., for development)
    skip_db_init = os.getenv("SKIP_DB_INIT", "true").lower() in ("true", "1", "yes")
    if skip_db_init:
        logger.info("Skipping database initialization in worker (already performed by entrypoint script)")
        return

    try:
        # Run Alembic migrations using API instead of subprocess
        logger.info("Running database migrations...")
        from alembic.config import Config

        from alembic import command

        # Create Alembic config
        alembic_cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
        # "%" is special in Alembic's config, and escaped passwords contain it
        alembic_cfg.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))

        # Run migrations
        command.upgrade(alembic_cfg, "head")
        logger.info("Database migrations completed successfully")

    except Exception as exc:
        logger.error(exc)
        # Fallback to SQLModel create_all
        try:
            logger.info("Falling back to SQLModel create_all...")
            SQLModel.metadata.create_all(engine)
            logger.info("Database tables created successfully (fallback)")
        except Exception as e:
            logger.error(e)
            raise


# Requests that may hold a database session at once, per web worker.
MAX_REQUEST_SESSIONS = 20
_request_session_slots = asyncio.Semaphore(MAX_REQUEST_SESSIONS)


async def get_session():
    """
    Get database session for a request.

    Most endpoints query the database on the event loop, so waiting there for a
    free connection would also stop the requests that are about to return one.
    Wait for a slot here instead, where other requests can keep running, and
    let the pool open extra connections for code that uses its own session.

    Use this as the only session dependency of a request: one that needs two
    slots could wait forever.
    """
    async with _request_session_slots:
        with Session(engine) as session:
            yield session


def _should_log_sql_requests() -> bool:
    return settings.log_sql_requests


@event.listens_for(engine, "before_cursor_execute")
def _log_integration_select(conn, cursor, statement, parameters, context, executemany):
    if not _should_log_sql_requests():
        return
    compact = " ".join(statement.split())
    if len(compact) > 800:
        compact = f"{compact[:800]}..."
    logger.info(
        "SQL statement path=%s request_id=%s",
        request_path_ctx.get(),
        request_id_ctx.get(),
        extra={
            "request_id": request_id_ctx.get(),
            "path": request_path_ctx.get(),
            "statement": compact,
        },
    )


@contextmanager
def get_session_context():
    """
    Get database session as context manager.

    Use this for background tasks and non-request contexts.
    Returns a context manager that yields a session.

    Example:
        with get_session_context() as session:
            # use session
            pass
    """
    session = Session(engine)
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def seed_initial_data():
    """Seed initial data if database is empty."""
    import os

    # Skip data seeding by default in production (seeding run by entrypoint script)
    # Set SKIP_DATA_SEEDING=false to enable seeding in workers (e.g., for development)
    skip_data_seeding = os.getenv("SKIP_DATA_SEEDING", "true").lower() in ("true", "1", "yes")
    if skip_data_seeding:
        logger.info("Skipping startup prompt seeding in worker (already handled by entrypoint script)")

    logger.info(
        "Checking startup data initialization (prompts may be skipped; instance details are always ensured)..."
    )

    with Session(engine) as session:
        try:
            # Import models here to avoid circular imports
            from app.models.prompt import Prompt

            if not skip_data_seeding:
                # Check if prompts exist
                existing_prompts = session.exec(select(Prompt)).first()
                if not existing_prompts:
                    logger.info("Seeding prompts data...")
                    seed_prompts(session)
                else:
                    logger.info("Prompts already exist, skipping prompt seeding")

            # Seed instance details
            seed_instance_details(session)

        except Exception as e:
            logger.error(e)
            # Don't raise the exception - seeding is not critical for app startup

def _seed_data_from_json(session: Session, model: type[SQLModel], file_path: Path, unique_field: str):
    """Generic function to seed data from a JSON file."""
    try:
        if not file_path.exists():
            logger.warning(f"Seed file not found: {file_path}")
            return

        with open(file_path, 'r', encoding='utf-8') as f:
            data_to_seed = json.load(f)

        # Fetch existing unique fields to avoid duplicates efficiently
        existing_items = session.exec(select(getattr(model, unique_field))).all()
        existing_set = set(existing_items)

        new_items_count = 0
        for item_data in data_to_seed:
            if item_data[unique_field] not in existing_set:
                session.add(model(**item_data))
                new_items_count += 1

        if new_items_count > 0:
            session.commit()
            logger.info(f"Seeded {new_items_count} new {model.__tablename__} successfully.")
        else:
            logger.info(f"All {model.__tablename__} already exist, no new items seeded.")

    except Exception as e:
        logger.error(e)
        session.rollback()


def seed_prompts(session: Session):
    """Seed prompts from JSON file."""
    from app.models.prompt import Prompt
    _seed_data_from_json(session, Prompt, PROJECT_ROOT / "scripts/prompts.json", "text")


def seed_instance_details(session: Session):
    """Seed the singleton InstanceDetail row and invalidate license cache if needed."""
    from app.core.install_id import generate_install_id
    from app.core.license_cache import get_license_cache
    from app.models.instance_detail import InstanceDetail

    install_id = None
    old_install_id = None
    is_sqlite = database_type == "sqlite"

    try:
        if is_sqlite:
            instance = session.exec(select(InstanceDetail).limit(1)).first()
        else:
            instance = session.exec(select(InstanceDetail).limit(1).with_for_update()).first()

        if not instance:
            logger.info("Initializing InstanceDetail with new install_id...")
            install_id = generate_install_id()
            instance = InstanceDetail(install_id=install_id, singleton_marker=1)
            session.add(instance)
            try:
                session.commit()
                session.refresh(instance)
            except IntegrityError:
                session.rollback()
                logger.warning("Concurrent InstanceDetail creation detected, retrying fetch")
                if is_sqlite:
                    instance = session.exec(select(InstanceDetail).limit(1)).first()
                else:
                    instance = session.exec(select(InstanceDetail).limit(1).with_for_update()).first()
                if not instance:
                    raise RuntimeError("Failed to create or retrieve InstanceDetail after concurrent creation") from None
                if instance.install_id:
                    install_id = instance.install_id
                else:
                    install_id = generate_install_id()
                    instance.install_id = install_id
                    session.add(instance)
                    session.commit()
                    session.refresh(instance)
        elif not instance.install_id:
            logger.info("Updating existing InstanceDetail with missing install_id...")
            install_id = generate_install_id()
            instance.install_id = install_id
            session.add(instance)
            session.commit()
            session.refresh(instance)
        else:
            current_install_id = generate_install_id()
            if instance.install_id != current_install_id:
                logger.warning(
                    "Detected install_id drift; rotating identity and clearing secrets",
                    extra={"old_install_id": instance.install_id, "new_install_id": current_install_id},
                )
                old_install_id = instance.install_id
                instance.install_id = current_install_id
                instance.plus_instance_secret = None
                instance.signed_license = None
                instance.license_validated_at = None
                install_id = current_install_id
                session.add(instance)
                session.commit()
                session.refresh(instance)
            else:
                install_id = instance.install_id
                logger.info("InstanceDetail already initialized with install_id")

    except IntegrityError as e:
        session.rollback()
        logger.error(f"IntegrityError during InstanceDetail seeding: {e}")
        raise RuntimeError(f"Failed to seed InstanceDetail due to constraint violation: {e}") from e
    except Exception as e:
        session.rollback()
        logger.error(f"Unexpected error during InstanceDetail seeding: {e}")
        raise

    if install_id:
        try:
            cache = get_license_cache()
            cache.invalidate(install_id, ["info"])
            logger.info(f"Invalidated license cache for install_id={install_id}")
            if old_install_id:
                cache.invalidate(old_install_id, ["info"])
                logger.info(f"Invalidated license cache for old install_id={old_install_id}")
        except Exception as e:
            logger.warning(f"Failed to invalidate license cache: {e}")


def init_db():
    """Initialize database with tables and seed data."""
    logger.info("Initializing database...")

    # Create tables
    create_db_and_tables()

    # Seed initial data
    seed_initial_data()

    logger.info("Database initialization completed")
