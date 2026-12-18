# =========================
# Stage 1: React Builder
# =========================
FROM node:24-bookworm-slim AS react-builder

WORKDIR /frontend

# Keep dependency installation cacheable and use the committed lockfile.
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ ./
RUN npm run build && test -f dist/index.html

# =========================
# Stage 2: Python Builder
# =========================
FROM python:3.12-slim-trixie AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
  PYTHONUNBUFFERED=1 \
  PYTHONPATH=/app \
  PATH=/root/.local/bin:$PATH

WORKDIR /app

# Install build dependencies (includes ffmpeg and HEIF support)
RUN apt-get update && apt-get install -y --no-install-recommends \
  build-essential \
  libffi-dev \
  libpq-dev \
  libmagic1t64 \
  libmagic-dev \
  curl \
  ffmpeg \
  libheif-dev \
  libde265-dev \
  pkg-config \
  && rm -rf /var/lib/apt/lists/*

# Use system Python so venv symlinks point to /usr/local/bin (survives COPY to runtime)
COPY uv.lock pyproject.toml ./
COPY --from=ghcr.io/astral-sh/uv:0.9.28 /uv /uvx /bin/
ENV UV_SYSTEM_PYTHON=1
# Dev and test packages (pytest, ruff, requests, ...) stay out of release images.
# The dev compose files set INSTALL_DEV=true so pytest works in the dev container.
ARG INSTALL_DEV=false
# pillow-heif is built from source against Debian's libheif. Its prebuilt wheels
# bundle the x265 encoder, which is GPL and would be loaded into the app's own
# process. Journiv only reads HEIC; Debian's libheif decodes it with libde265 (LGPL).
RUN if [ "$INSTALL_DEV" = "true" ]; then dev_flag=--dev; else dev_flag=--no-dev; fi \
  && uv sync --locked "$dev_flag" --no-editable --no-install-project --no-binary-package pillow-heif

# =========================
# Stage 3: App source
# =========================
# Python loads only the compiled Plus module built for its own version and CPU,
# so drop the others here. Deleting them in the runtime stage wouldn't save space.
FROM python:3.12-slim-trixie AS app-source

COPY app/ /app/
RUN suffix="$(python -c 'import sysconfig; print(sysconfig.get_config_var("EXT_SUFFIX"))')" \
  && test -n "$suffix" \
  && find /app/plus -name 'plus_features.cpython-*.so' ! -name "plus_features$suffix" -delete

# =========================
# Stage 4: Runtime
# =========================
FROM python:3.12-slim-trixie AS runtime

ARG REQUIRE_PLUS_FEATURES=false

ENV PYTHONDONTWRITEBYTECODE=1 \
  PYTHONUNBUFFERED=1 \
  PYTHONPATH=/app \
  PATH=/opt/venv/bin:/root/.local/bin:$PATH \
  ENVIRONMENT=production \
  LOG_LEVEL=INFO \
  REACT_WEB_BUILD_PATH=/opt/journiv/react-web \
  LEGACY_WEB_BUILD_PATH=/opt/journiv/legacy-web

WORKDIR /app

# The base image can lag behind Debian security updates, so install them here.
# Without Error-Mode=any, a package index that can't be fetched is only a warning.
RUN apt-get update -o APT::Update::Error-Mode=any \
  && apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*

# Nothing installs packages at runtime, and the app's own environment in /opt/venv
# has no pip. This removes the base image's copy, which often has open CVEs.
RUN python -m pip uninstall -y --root-user-action=ignore pip

# Install runtime dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
  libmagic1t64 \
  curl \
  ffmpeg \
  libffi8 \
  libpq5 \
  ca-certificates \
  libheif1 \
  libde265-0 \
  libpango-1.0-0 \
  libpangoft2-1.0-0 \
  libharfbuzz-subset0 \
  tini \
  && rm -rf /var/lib/apt/lists/*

# Print FFmpeg's build options and licence to the build log. This only reports
# them: it fails if FFmpeg can't run, not because of which licence it has.
RUN ffmpeg -L

# Fonts for PDF export. The DejaVu fonts installed with the libraries above cover
# Latin, Greek, Cyrillic, Arabic and Hebrew. These add Chinese, Japanese and
# Korean, then Thai, Indic and other South-East Asian scripts, then emoji.
# The serif CJK fonts are left out because the export never uses them (54 MB).
RUN apt-get update && apt-get install -y --no-install-recommends \
  -o Dpkg::Options::="--path-exclude=/usr/share/fonts/opentype/noto/NotoSerifCJK-*" \
  fonts-noto-cjk \
  fonts-noto-ui-core \
  fonts-noto-color-emoji \
  && rm -rf /var/lib/apt/lists/*

# Copy venv to /opt/venv (survives volume mount .:/app in dev); symlinks point to /usr/local/bin/python3.12
COPY --from=builder /app/.venv /opt/venv

# Nothing the app loads may contain x265 (GPL). FFmpeg's own libraries use it,
# but FFmpeg runs as a separate program. Check the venv, libheif's plugins, and
# what pillow-heif reports, and that HEIC can still be decoded.
RUN ! find /opt/venv -name '*x265*' | grep . \
  && ! find /usr/lib -path '*libheif*' -name '*x265*' | grep . \
  && /opt/venv/bin/python -c 'import pillow_heif as h; i = h.libheif_info(); print(i); \
assert "x265" not in str(i).lower(), "x265 is loaded"; \
assert any("HEVC" in d for d in i["decoders"].values()), "no HEVC decoder"'

# Copy app code and assets
COPY --from=app-source /app/ app/

# Copy database migration files
COPY alembic/ alembic/
COPY alembic.ini .

# Copy scripts directory (seed data and entrypoint)
COPY scripts/prompts.json scripts/prompts.json
COPY scripts/docker-entrypoint.sh scripts/docker-entrypoint.sh
COPY journiv-admin journiv-admin

# Copy both compiled SPAs. React is built in this Dockerfile; Flutter remains
# the intentionally tracked release artifact produced by journiv-frontend's
# build_web.sh with --base-href /legacy/.
COPY --from=react-builder /frontend/dist/ /opt/journiv/react-web/
COPY web/ /opt/journiv/legacy-web/

# Copy licenses, including the third-party notices and the written source offer
COPY LICENSE.md THIRD_PARTY_LICENSES.md ./

RUN adduser --disabled-password --gecos "" --uid 1000 appuser \
  && mkdir -p /data/media /data/logs \
  && chmod +x scripts/docker-entrypoint.sh \
  && chmod +x journiv-admin \
  && chmod -R a+rX /opt/venv \
  && chmod o+x /usr/local/bin/python3.12 /usr/local/bin/python3 \
  && chmod -R a+rwX /data \
  && chown -R appuser:appuser /app /data /opt/venv /opt/journiv

USER appuser

# Release builds must be able to load Plus. The app starts without it if loading
# fails, so check here, on each platform, before the image is pushed. This loads
# the whole app, because Plus can also fail by conflicting with the app's models.
# The settings are placeholders that let it load, and apply only to this step.
RUN if [ "$REQUIRE_PLUS_FEATURES" = "true" ]; then \
    SECRET_KEY=placeholder-for-the-build-time-plus-check \
    DOMAIN_SCHEME=https \
    DATABASE_URL=sqlite:////tmp/plus-check.db \
    python -c 'import sys, app.main, app.plus; sys.exit(None if app.plus.PLUS_AVAILABLE else "ERROR: the Plus module did not load")' \
    && ls -l /app/app/plus/*.so \
    && rm -f /data/logs/*; \
  fi

EXPOSE 8000

# Docker already runs this in a shell. `exec` leaves no child processes behind
# when Docker kills a check that took too long.
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD case "${SERVICE_ROLE:-${SERVICE_ROLE_HEALTHCHECK:-app}}" in \
  celery-worker) exec /opt/venv/bin/python -m celery -A app.core.celery_app inspect ping -d "celery@$(hostname)" --timeout=5 ;; \
  celery-beat) test -f /tmp/celerybeat.pid && kill -0 "$(cat /tmp/celerybeat.pid)" ;; \
  admin-cli) exit 0 ;; \
  plus-service) exec curl -f http://localhost:${APP_PORT:-8000}/health ;; \
  *) exec curl -f http://localhost:8000/api/v1/health ;; \
  esac

# Run tini as process 1, for every role. It passes signals on to the app and
# cleans up orphaned processes, which Celery doesn't do. With -s it also works
# when Compose sets `init: true` and Docker's own init is process 1.
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/app/scripts/docker-entrypoint.sh"]
