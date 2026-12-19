#!/usr/bin/env python3
"""
Run a development Journiv for this checkout, seeded with test data.

Each checkout or worktree gets its own stack: its own containers (the compose
project is named after the folder), its own ./data, and its own port, so
several can run at once.

    mise run dev          # build, start, and seed on first run
    mise run dev:seed     # seed again (adds only what is missing)
    mise run dev:reset    # delete this checkout's data, start again, and seed
    mise run dev:down     # stop the stack
    mise run dev:status   # show the URL, login and containers

The first run writes a .env for development (SECRET_KEY, a free APP_PORT, and
for PostgreSQL a password and a free POSTGRES_HOST_PORT) unless one exists, and
keeps the seed account's password in data/.dev-login. Both are gitignored.

Set JOURNIV_DEV_DB=postgres on the first run to use PostgreSQL instead of SQLite.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = ROOT / ".env"
DATA = ROOT / "data"
LOGIN_FILE = DATA / ".dev-login"
SEED_EMAIL = "dev@example.com"
COMPOSE_FILES = {"sqlite": "docker-compose.dev.sqlite.yml", "postgres": "docker-compose.dev.yml"}


SHELL_FIRST = ("APP_PORT", "POSTGRES_HOST_PORT", "COMPOSE_PROJECT_NAME")


def read_env(with_shell: bool = True) -> dict[str, str]:
    values: dict[str, str] = {}
    if ENV_FILE.exists():
        for raw in ENV_FILE.read_text().splitlines():
            line = raw.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                value = value.strip()
                if value[:1] in ("'", '"'):
                    value = value[1:].split(value[0], 1)[0]
                else:
                    # An unquoted value ends at an inline comment, as Compose reads it.
                    value = re.split(r"\s+#", value, maxsplit=1)[0].strip()
                values[key.strip()] = value
    # Compose takes these from the shell before .env, so this script does too.
    if with_shell:
        for key in SHELL_FIRST:
            if os.environ.get(key):
                values[key] = os.environ[key]
    return values


def append_env(values: dict[str, str]) -> None:
    lines = [f"{key}={value}" for key, value in values.items()]
    existing = ENV_FILE.read_text() if ENV_FILE.exists() else ""
    if existing and not existing.endswith("\n"):
        existing += "\n"
    # Not made owner-only: the dev containers mount the checkout and read .env
    # as UID 1000, which isn't the host user on every Linux machine.
    ENV_FILE.write_text(existing + "\n".join(lines) + "\n")


def free_port(start: int, taken: set[int]) -> int:
    for port in range(start, start + 200):
        if port in taken:
            continue
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
        return port
    raise SystemExit(f"No free port found from {start}")


def ports_used_by_docker() -> set[int]:
    """Host ports that containers ask for, including stopped ones."""
    try:
        ids = subprocess.run(["docker", "ps", "-aq"], capture_output=True, text=True, check=True).stdout.split()
        if not ids:
            return set()
        out = subprocess.run(
            ["docker", "inspect", "--format", "{{json .HostConfig.PortBindings}}", *ids],
            capture_output=True, text=True, check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return set()
    return {int(port) for port in re.findall(r'"HostPort":"(\d+)"', out)}


def ensure_env() -> dict[str, str]:
    """Write the development settings this stack needs, keeping any already set."""
    saved = read_env(with_shell=False)
    env = read_env()
    added: dict[str, str] = {}
    database = env.get("JOURNIV_DEV_DB") or os.environ.get("JOURNIV_DEV_DB", "sqlite")
    if database not in COMPOSE_FILES:
        raise SystemExit(f"JOURNIV_DEV_DB must be one of {', '.join(COMPOSE_FILES)}")
    taken = ports_used_by_docker()
    defaults = {
        "JOURNIV_DEV_DB": database,
        "SECRET_KEY": secrets.token_urlsafe(32),
        "DOMAIN_NAME": "localhost",
        "APP_PORT": str(free_port(8000, taken)),
        # The seed signs in more often than the login limit allows.
        "RATE_LIMITING_ENABLED": "false",
        # Saved so plain `docker compose` and scripts/migrate.sh use the same stack.
        "COMPOSE_PROJECT_NAME": default_project_name(),
    }
    if database == "postgres":
        defaults["POSTGRES_PASSWORD"] = secrets.token_urlsafe(18)
        defaults["POSTGRES_HOST_PORT"] = str(free_port(15432, taken))
    for key, value in defaults.items():
        if key not in saved:
            # A value given only in the shell is saved too, so later commands agree.
            added[key] = env.get(key, value)
    if added:
        if not ENV_FILE.exists():
            ENV_FILE.write_text("# Development settings written by scripts/dev.py\n")
        append_env(added)
        print(f"Wrote {', '.join(added)} to .env")
    return read_env()


def default_project_name() -> str:
    """The folder name, plus a short hash of the path so two folders with one name differ."""
    name = re.sub(r"[^a-z0-9_-]+", "-", ROOT.name.lower()).strip("-") or "journiv"
    return f"journiv-dev-{name}-{hashlib.sha256(str(ROOT).encode()).hexdigest()[:6]}"


def compose(env: dict[str, str], *args: str, check: bool = True) -> subprocess.CompletedProcess:
    command = [
        "docker", "compose", "-p", env["COMPOSE_PROJECT_NAME"],
        "-f", COMPOSE_FILES[env["JOURNIV_DEV_DB"]], *args,
    ]
    return subprocess.run(command, cwd=ROOT, check=check)


def api_url(env: dict[str, str]) -> str:
    return f"http://127.0.0.1:{env['APP_PORT']}/api/v1"


def wait_healthy(env: dict[str, str], timeout: float = 240) -> None:
    deadline = time.time() + timeout
    print(f"Waiting for {api_url(env)}/health …")
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{api_url(env)}/health", timeout=5) as response:
                if json.load(response).get("status") == "healthy":
                    return
        except (urllib.error.URLError, OSError, ValueError):
            pass
        time.sleep(2)
    raise SystemExit("Journiv didn't become healthy. See: docker compose -p "
                     f"{env['COMPOSE_PROJECT_NAME']} -f {COMPOSE_FILES[env['JOURNIV_DEV_DB']]} logs app")


def login_password() -> str:
    if LOGIN_FILE.exists():
        return LOGIN_FILE.read_text().strip()
    (DATA / "sync").mkdir(parents=True, exist_ok=True)
    password = secrets.token_urlsafe(12) + "aA1!"
    LOGIN_FILE.write_text(password + "\n")
    LOGIN_FILE.chmod(0o600)
    return password


def check_owner(env: dict[str, str]) -> None:
    """Make sure the port is this stack's app before sending it the seed login."""
    result = subprocess.run(
        ["docker", "compose", "-p", env["COMPOSE_PROJECT_NAME"], "-f", COMPOSE_FILES[env["JOURNIV_DEV_DB"]],
         "port", "app", "8000"],
        cwd=ROOT, capture_output=True, text=True,
    )
    published = {line.rsplit(":", 1)[-1] for line in result.stdout.split()}
    if env["APP_PORT"] not in published:
        raise SystemExit(f"Port {env['APP_PORT']} isn't this checkout's dev stack "
                         f"({env['COMPOSE_PROJECT_NAME']}). Start it with: mise run dev")


def seed(env: dict[str, str], extra: list[str]) -> None:
    check_owner(env)
    if not shutil.which("uv"):
        raise SystemExit("uv is needed to seed (it provides Pillow for the photos)")
    subprocess.run(
        ["uv", "run", "python", "scripts/seed_dev_data.py", "--api-url", api_url(env),
         "--media-dir", str(DATA / "seed-media"), *extra],
        cwd=ROOT, check=True,
        env={**os.environ, "JOURNIV_SEED_PASSWORD": login_password()},
    )


def show(env: dict[str, str]) -> None:
    print(f"\nJourniv: http://localhost:{env['APP_PORT']}")
    print(f"Sign in as {SEED_EMAIL} (also casey@example.com); "
          f"the password is in {LOGIN_FILE.relative_to(ROOT)}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["up", "seed", "reset", "down", "status"])
    parser.add_argument("--no-seed", action="store_true", help="Start without seeding")
    parser.add_argument("--yes", action="store_true", help="Don't ask before deleting data on reset")
    parser.epilog = "Arguments after -- go to seed_dev_data.py, such as: dev.py seed -- --bulk 2000"
    argv = sys.argv[1:]
    extra = argv[argv.index("--") + 1:] if "--" in argv else []
    args = parser.parse_args(argv[: argv.index("--")] if "--" in argv else argv)
    # The checkout's password goes only to this checkout's stack.
    refused = [arg for arg in extra if arg.split("=", 1)[0] in ("--api-url", "--email", "--password")]
    if refused:
        parser.error(f"{', '.join(refused)} can't be passed through; run scripts/seed_dev_data.py directly")

    env = ensure_env()
    if args.command == "down":
        compose(env, "down")
        return
    if args.command == "status":
        compose(env, "ps")
        show(env)
        return
    if args.command == "seed":
        check_owner(env)
        wait_healthy(env)
        seed(env, extra)
        show(env)
        return
    if args.command == "reset":
        if not args.yes:
            try:
                answer = input(f"Delete {DATA.relative_to(ROOT)}/ for {ROOT.name} and start again? [y/N] ")
            except EOFError:
                answer = ""
            if answer.strip().lower() not in ("y", "yes"):
                raise SystemExit("Nothing deleted.")
        if DATA.is_symlink() or (DATA.exists() and DATA.resolve().parent != ROOT.resolve()):
            raise SystemExit(f"{DATA.relative_to(ROOT)} is a link or lies outside this checkout; "
                             "delete it yourself if that's what you want.")
        compose(env, "down", "-v")
        # Containers may have written files as root; remove them from inside one.
        if DATA.exists():
            subprocess.run(["docker", "run", "--rm", "-v", f"{DATA}:/data", "alpine",
                            "sh", "-c", "rm -rf /data/* /data/.[!.]*"], check=False)
            shutil.rmtree(DATA, ignore_errors=True)
        if DATA.exists():
            raise SystemExit(f"Couldn't delete {DATA.relative_to(ROOT)}/; nothing was started.")
    # Created here, so Docker doesn't create them owned by root (rootful Docker on
    # Linux). data/sync is mounted on its own, so it needs creating too.
    (DATA / "sync").mkdir(parents=True, exist_ok=True)
    compose(env, "up", "-d", "--build")
    wait_healthy(env)
    if not args.no_seed:
        seed(env, extra)
    show(env)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
