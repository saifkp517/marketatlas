#!/usr/bin/env bash
# Run one pipeline run. Used by cron and systemd. Loads .env (ANTHROPIC_API_KEY) if present.
# Needs the source and sampler APIs up (services.sh start, or their own units).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ -f .env ]] && set -a && . ./.env && set +a
exec .venv/bin/python run.py "$@"
