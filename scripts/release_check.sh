#!/usr/bin/env bash
# Test a published Journiv image before pointing `latest` at it.
#
#   scripts/release_check.sh <image tag> <previous release tag> [sqlite|postgres]
#   scripts/release_check.sh 0.1.0-beta.27 0.1.0-beta.26
#
# Either image can also be given as a digest (sha256:...).
#
# Runs on SQLite and Postgres unless one is named. For each database it:
#   1. starts the previous release, adds data, upgrades to the new image and
#      checks that the data is still there
#   2. runs the API integration tests against the new image
#   3. runs the browser tests against the new image and the frontend inside it
#   4. checks the server log for unhandled errors
#
# Everything runs in throwaway containers and volumes on port 18000, so a
# Journiv instance already running on this machine is not touched. A real Plus
# licence is not tested: each one is tied to a single installation.
#
# To test a build that isn't published, tag it as swalabtech/journiv-app:<tag>
# and set RELEASE_CHECK_LOCAL=1.
#
# Needs Docker, uv, and Node packages installed in frontend/ (npm ci), plus
# `npx playwright install chromium` once.
set -uo pipefail

if [ $# -lt 2 ]; then
  sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
fi

REPO=swalabtech/journiv-app
image_ref() { # tag or digest
  case "$1" in
    sha256:*) echo "$REPO@$1" ;;
    *) echo "$REPO:$1" ;;
  esac
}
NEW="$(image_ref "$1")"
OLD="$(image_ref "$2")"
case "${3-both}" in
  both) DATABASES="sqlite postgres" ;;
  sqlite | postgres) DATABASES="$3" ;;
  *)
    echo "Unknown database '$3': use sqlite or postgres, or leave it out for both."
    exit 2
    ;;
esac
PORT="${RELEASE_CHECK_PORT:-18000}"
URL="http://127.0.0.1:$PORT"
ID="journiv-release-check-$$"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mktemp -d)"
RESULTS=()
FAILED=0
cd "$ROOT" || exit 1

record() { # name, exit code
  if [ "$2" -eq 0 ]; then
    RESULTS+=("PASS  $1")
  else
    RESULTS+=("FAIL  $1")
    FAILED=1
  fi
  echo "${RESULTS[${#RESULTS[@]}-1]}"
}

wait_gone() { # `docker stop` can return before a --rm container is removed
  for _ in $(seq 1 30); do
    grep -qE "^$ID-($1)$" <<<"$(docker ps -a --format '{{.Names}}')" || return 0
    sleep 1
  done
  return 1
}

# Only ever touches names that start with this run's own ID.
cleanup_db() {
  docker stop "$ID-app" "$ID-worker" "$ID-valkey" "$ID-postgres" >/dev/null 2>&1
  wait_gone "app|worker|valkey|postgres"
  docker volume rm "$ID-data" >/dev/null 2>&1
  docker network rm "$ID" >/dev/null 2>&1
}
trap cleanup_db EXIT
trap 'exit 130' INT TERM

start_app() { # image
  docker run -d --rm --name "$ID-app" --network "$ID" -p "127.0.0.1:$PORT:8000" \
    --env-file "$OUT/env" -e SERVICE_ROLE=app -v "$ID-data:/data" "$1" >/dev/null || return 1
  for _ in $(seq 1 120); do
    curl -fs "$URL/api/v1/health" >/dev/null 2>&1 && break
    sleep 1
  done
  if ! curl -fs "$URL/api/v1/health" >/dev/null; then
    docker logs "$ID-app" 2>&1 | tail -40
    return 1
  fi
  docker run -d --rm --name "$ID-worker" --network "$ID" \
    --env-file "$OUT/env" -e SERVICE_ROLE=celery-worker -v "$ID-data:/data" "$1" >/dev/null
}

stop_app() {
  docker stop "$ID-app" "$ID-worker" >/dev/null 2>&1
  wait_gone "app|worker"
}

run_pytest() { # log name, pytest arguments
  local log="$OUT/$1.log"
  shift
  JOURNIV_API_BASE_URL="$URL/api/v1" PYTHONPATH="$ROOT" \
    uv run pytest "$@" -q --tb=short --no-cov -p no:cacheprovider >"$log" 2>&1
  local code=$?
  grep -E "^(FAILED|ERROR)|passed|failed" "$log" | tail -8
  return $code
}

check_database() {
  local db="$1" database_url="sqlite:////data/journiv.db"
  echo
  echo "== $db =="
  docker network create "$ID" >/dev/null || return 1
  docker run -d --rm --name "$ID-valkey" --network "$ID" --network-alias valkey \
    valkey/valkey:9.0-alpine >/dev/null || return 1

  if [ "$db" = postgres ]; then
    local password
    password="$(openssl rand -hex 16)"
    database_url="postgresql://journiv:$password@postgres:5432/journiv"
    docker run -d --rm --name "$ID-postgres" --network "$ID" --network-alias postgres \
      -e POSTGRES_USER=journiv -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=journiv \
      postgres:18.1 >/dev/null || return 1
    for _ in $(seq 1 60); do
      docker exec "$ID-postgres" pg_isready -h 127.0.0.1 -U journiv >/dev/null 2>&1 && break
      sleep 1
    done
  fi

  cat >"$OUT/env" <<ENV
SECRET_KEY=$(openssl rand -hex 32)
DOMAIN_NAME=localhost
DOMAIN_SCHEME=http
ENVIRONMENT=production
DB_DRIVER=$db
DATABASE_URL=$database_url
REDIS_URL=redis://valkey:6379/0
CELERY_BROKER_URL=redis://valkey:6379/0
CELERY_RESULT_BACKEND=redis://valkey:6379/0
RATE_LIMITING_ENABLED=false
DISABLE_SIGNUP=false
ENV

  start_app "$OLD" && run_pytest "$db-seed" tests/upgrade/seed_old_data.py
  record "$db: add data on $2" $?
  stop_app

  start_app "$NEW" && run_pytest "$db-upgrade" tests/upgrade/verify_after_upgrade.py
  record "$db: data is intact after upgrading" $?

  # Save the response first, so a request that fails part-way can't pass.
  local config
  config="$(curl -fs "$URL/api/v1/instance/config")" && grep -q '"available":true' <<<"$config"
  record "$db: Plus module loads" $?

  run_pytest "$db-integration" tests/integration
  record "$db: API integration tests" $?

  # One retry, because requests can fail when a server worker restarts. A test
  # that needed it is listed as flaky, so it still shows.
  (
    cd frontend &&
      JOURNIV_E2E_BASE_URL="$URL" JOURNIV_E2E_API_URL="$URL" JOURNIV_E2E_SKIP_WEBSERVER=1 \
        npx playwright test --reporter=list --workers=2 --retries=1
  ) >"$OUT/$db-browser.log" 2>&1
  local code=$?
  grep -E "^ +[0-9]+ (passed|failed|flaky|skipped|did not run)|^ +\[chromium\]" "$OUT/$db-browser.log" | sort -u
  record "$db: browser tests" $code

  docker logs "$ID-app" >"$OUT/$db-app.log" 2>&1
  local have_log=$?
  docker logs "$ID-worker" >"$OUT/$db-worker.log" 2>&1

  # The tests can pass while the server logs unhandled errors, so check for them.
  # If the app crashed, its container and log are gone, which is a failure too.
  local errors
  if [ "$have_log" -ne 0 ]; then
    echo "  The app container is gone, so its log can't be checked."
    record "$db: no unhandled server errors" 1
  else
    errors="$(grep -c "Exception in ASGI application" "$OUT/$db-app.log")"
    [ "$errors" -eq 0 ] || echo "  $errors unhandled errors, see $OUT/$db-app.log"
    [ "$errors" -eq 0 ]
    record "$db: no unhandled server errors" $?
  fi

  cleanup_db
}

docker pull -q "$OLD" || exit 1
if [ -z "${RELEASE_CHECK_LOCAL:-}" ]; then
  docker pull -q "$NEW" || exit 1
fi
echo "Testing $(docker run --rm --entrypoint /opt/venv/bin/python "$NEW" -c 'import re; print(re.search(r"__version__ = \"(.+?)\"", open("/app/app/__init__.py").read())[1])')"

docker run --rm -u 0 --entrypoint bash "$NEW" -c \
  'apt-get update -qq -o APT::Update::Error-Mode=any && plan="$(apt-get -s upgrade)" &&
    ! grep "^Inst" <<<"$plan"'
record "no Debian updates missing" $?

# PDF export prints empty boxes for any script without a font. und-zsye is emoji.
docker run --rm --entrypoint sh "$NEW" -c '
  for lang in en el ru ar he ja ko zh-cn zh-tw th lo km my hi bn ta te gu pa kn ml si und-zsye; do
    [ -n "$(fc-list ":lang=$lang")" ] || missing="$missing $lang"
  done
  [ -z "$missing" ] || { echo "  No font for:$missing"; exit 1; }'
record "PDF export has fonts for every supported script" $?

for db in $DATABASES; do
  check_database "$db" "$2" || { record "$db: set up" 1; cleanup_db; }
done

echo
echo "== Results for $NEW =="
printf '%s\n' "${RESULTS[@]}"
echo "Logs: $OUT"
rm -f "$OUT/env"
exit $FAILED
