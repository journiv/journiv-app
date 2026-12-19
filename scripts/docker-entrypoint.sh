#!/bin/sh
set -e

# /opt/venv survives volume mount .:/app; use venv Python for -m (shebangs in bin/ point to system python3.12)
PYTHON=/opt/venv/bin/python
echo "Ensuring data directories exist..."
mkdir -p /data/media /data/logs
# The Markdown sync folder, when it sits inside /data (as in the dev stacks).
# A separate mount is the operator's to create; it is left alone.
case "${JOURNIV_SYNC_ROOT:-}" in
  /data/*) mkdir -p "${JOURNIV_SYNC_ROOT}" ;;
esac

# If the container is stopped while migrations run, let the current step finish
# and then exit. Without this the shell stops at once and the migration is killed
# part-way. The `exec` calls below clear it, so the app handles its own signals.
trap 'exit 143' TERM

if [ "${SERVICE_ROLE}" = "celery-worker" ]; then
  echo "Starting Celery worker..."
  # Compose passes a whole "celery ... worker <options>" command. Keep only the
  # options and put them after the defaults, so that they win.
  while [ $# -gt 0 ]; do
    arg="$1"
    shift
    [ "$arg" = "worker" ] && break
  done
  # Without --concurrency, Celery starts one process per CPU core, at roughly
  # 70 MB each.
  exec "$PYTHON" -m celery -A app.core.celery_app worker \
    --loglevel=info \
    --concurrency="${CELERY_WORKER_CONCURRENCY:-1}" \
    --max-memory-per-child="${CELERY_WORKER_MAX_MEMORY_PER_CHILD_KB:-300000}" \
    --max-tasks-per-child="${CELERY_WORKER_MAX_TASKS_PER_CHILD:-200}" \
    "$@"
elif [ "${SERVICE_ROLE}" = "celery-beat" ]; then
  echo "Starting Celery beat..."
  # A file left by a crash could name a process that now exists, such as tini,
  # and beat would then refuse to start.
  rm -f /tmp/celerybeat.pid
  exec "$PYTHON" -m celery -A app.core.celery_app beat --loglevel=info --scheduler redbeat.RedBeatScheduler --pidfile=/tmp/celerybeat.pid
elif [ "${SERVICE_ROLE}" = "plus-service" ]; then
  echo "Starting Journiv Plus standalone service on port ${APP_PORT:-8000}..."
  # NOTE: No migrations — schema management is owned by the main 'app' role.
  # Required env vars: DB_DRIVER/POSTGRES_PASSWORD (or DATABASE_URL), SECRET_KEY.
  exec "$PYTHON" -m uvicorn app.plus.standalone:app \
    --host 0.0.0.0 \
    --port "${APP_PORT:-8000}" \
    --workers "${UVICORN_WORKERS:-1}" \
    --log-level info
elif [ "${SERVICE_ROLE}" = "admin-cli" ]; then
  if [ $# -eq 0 ]; then
    echo "Starting admin-cli in idle mode (sleep infinity)..."
    exec sleep infinity
  fi
  # If arguments provided, they will be handled by the custom command block below
fi

# For app role or custom commands, we typically want migrations and seeds
if [ "${SERVICE_ROLE:-app}" = "app" ] || [ $# -gt 0 ]; then
  echo "Running database migrations in entrypoint script..."
  "$PYTHON" -c "from alembic.config import main; main(['upgrade', 'head'])"

  echo "Seeding initial data in entrypoint script..."
  SKIP_DATA_SEEDING=false "$PYTHON" -c "from app.core.database import seed_initial_data; seed_initial_data()"
fi

# If a custom command was passed (e.g. from docker-compose 'command' or 'docker run'), execute it
if [ $# -gt 0 ]; then
  echo "Executing custom command: $*"
  exec "$@"
fi

# Default behavior: Start Gunicorn if role is 'app'
if [ "${SERVICE_ROLE:-app}" = "app" ]; then
  RELOAD_FLAG=""
  if [ "${ENVIRONMENT}" = "development" ]; then
    echo "Starting Gunicorn in development mode with hot reload..."
    RELOAD_FLAG="--reload"
  else
    echo "Starting Gunicorn..."
  fi

  # Each worker restart can drop requests that have arrived but have not been
  # read yet, so keep restarts rare. They still happen because memory grows
  # slowly, by about 0.4 MB per 1,000 requests. Set to 0 to turn them off.
  #
  # Gunicorn closes idle connections after 2 seconds by default, which drops a
  # request sent at that moment. Keep them open longer than browsers and
  # reverse proxies usually wait between requests.
  exec "$PYTHON" -m gunicorn app.main:app \
    ${RELOAD_FLAG} \
    -w ${GUNICORN_WORKERS:-2} \
    -k uvicorn.workers.UvicornWorker \
    --worker-connections 1000 \
    --max-requests ${GUNICORN_MAX_REQUESTS:-50000} \
    --max-requests-jitter ${GUNICORN_MAX_REQUESTS_JITTER:-5000} \
    --timeout ${GUNICORN_TIMEOUT:-300} \
    --keep-alive ${GUNICORN_KEEP_ALIVE:-75} \
    --access-logfile - \
    -b 0.0.0.0:8000
else
  echo "Service role '${SERVICE_ROLE}' has no default command. Exiting."
  exit 1
fi
