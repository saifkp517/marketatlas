#!/usr/bin/env bash
# Runs on the VPS after the code is updated: install, unpack the build, migrate, restart.
# Needs backend/.env (see backend/.env.example) and backend/dist.tgz from the workflow.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "[deploy] backend"
cd backend
npm ci --no-audit --no-fund
# dist is built by GitHub Actions and uploaded as dist.tgz (the VPS has too little RAM to build).
rm -rf dist && tar xzf dist.tgz && rm dist.tgz

echo "[deploy] migrations"
# In a subshell: exported .env values would end up in pm2's saved environment, where they beat
# later .env edits (the backend loads .env itself and never overrides a variable already set).
# The headline tables (src/storage) have their own migrations; they need pgvector from the main ones.
(set -a; . ./.env; set +a; npm run db:migrate; npm run db:migrate:storage)

echo "[deploy] restart"
cd ..
pm2 startOrReload deploy/ecosystem.config.cjs --update-env
pm2 save
echo "[deploy] done"
