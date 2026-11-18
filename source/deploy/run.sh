#!/usr/bin/env bash
# Wrapper used by cron and systemd: cd to the project, load .env, run a script with the venv.
set -euo pipefail
APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP"
if [[ -f .env ]]; then set -a; source .env; set +a; fi
exec "$APP/.venv/bin/python" "$APP/$1" "${@:2}"
