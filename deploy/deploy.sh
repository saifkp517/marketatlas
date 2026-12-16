#!/usr/bin/env bash
# Runs on the VPS after the code is updated. GitHub Actions already installed the packages and
# built the app; this unpacks that (release.tgz = dist + node_modules), migrates and restarts.
# Nothing is installed or built here: the VPS has too little RAM. Needs backend/.env.
set -euo pipefail
cd "$(dirname "$0")/../backend"

restart() { pm2 startOrReload ../deploy/ecosystem.config.cjs --update-env; }
healthy() {
  local port
  port=$(sed -n 's/^PORT=//p' .env | tr -d "\"' \r")
  # Up to 3 minutes: starting is slow while a small server is swapping.
  for _ in $(seq 180); do
    curl -fsS -m 5 "http://127.0.0.1:${port:-4000}/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

echo "[deploy] unpack"
# Next to the running version, which is not touched until the migrations have passed.
rm -rf next && mkdir next
tar xzf release.tgz -C next
rm release.tgz

echo "[deploy] migrations"
node next/dist/db/migrate.js

echo "[deploy] restart"
rm -rf old && mkdir old
for d in dist node_modules; do
  if [ -d "$d" ]; then mv "$d" old/; fi
  mv "next/$d" .
done
rmdir next
if ! restart || ! healthy; then
  echo "[deploy] the new version did not start; last log lines:"
  pm2 logs marketatlas-backend --lines 30 --nostream || true
  if [ -d old/dist ] && [ -d old/node_modules ]; then
    echo "[deploy] putting the previous version back"
    rm -rf dist node_modules
    mv old/dist old/node_modules .
    restart
  fi
  exit 1
fi
rm -rf old
pm2 save
echo "[deploy] done"
