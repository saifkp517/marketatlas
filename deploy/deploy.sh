#!/usr/bin/env bash
# Runs on the VPS after the code is updated: build, migrate, restart.
# Needs backend/.env (see backend/.env.example). Safe to run by hand: bash deploy/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "[deploy] waitlist page"
(cd waitlist && npm ci --no-audit --no-fund && npm run build)

echo "[deploy] backend"
cd backend
npm ci --no-audit --no-fund
npm run build

echo "[deploy] migrations"
set -a; . ./.env; set +a
npm run db:migrate

echo "[deploy] restart"
cd ..
pm2 startOrReload deploy/ecosystem.config.cjs --update-env
pm2 save
echo "[deploy] done"
