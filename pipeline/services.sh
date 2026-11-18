#!/usr/bin/env bash
# Start / stop the three module APIs locally (pipeline's depends on the other two). Each runs in its own venv.
#   pipeline/services.sh start|stop|status|restart
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN="$ROOT/pipeline/data/services"
mkdir -p "$RUN"

# name | folder | uvicorn binary | port
SERVICES=("source|source|.venv/bin/uvicorn|8001" "sampler|sampler|venv/bin/uvicorn|8002" "pipeline|pipeline|.venv/bin/uvicorn|8003")

start() {
  for s in "${SERVICES[@]}"; do IFS='|' read -r name dir bin port <<<"$s"
    if [[ -f "$RUN/$name.pid" ]] && kill -0 "$(cat "$RUN/$name.pid")" 2>/dev/null; then
      echo "$name: already running (pid $(cat "$RUN/$name.pid"))"; continue; fi
    (cd "$ROOT/$dir"; nohup "./$bin" api:app --host 127.0.0.1 --port "$port" \
        >"$RUN/$name.log" 2>&1 </dev/null & echo $! >"$RUN/$name.pid")
    echo "$name: starting on :$port (log: pipeline/data/services/$name.log)"
  done
  for s in "${SERVICES[@]}"; do IFS='|' read -r name dir bin port <<<"$s"
    for _ in $(seq 1 60); do curl -fs "localhost:$port/health" >/dev/null && break; sleep 1; done
  done
  status
}

stop() {
  for s in "${SERVICES[@]}"; do IFS='|' read -r name _ _ _ <<<"$s"
    if [[ -f "$RUN/$name.pid" ]] && kill "$(cat "$RUN/$name.pid")" 2>/dev/null; then echo "$name: stopped"; else echo "$name: not running"; fi
    rm -f "$RUN/$name.pid"
  done
}

status() {
  for s in "${SERVICES[@]}"; do IFS='|' read -r name _ _ port <<<"$s"
    if curl -fs "localhost:$port/health" >/dev/null; then echo "$name: up on :$port"; else echo "$name: DOWN"; fi
  done
}

case "${1:-}" in
  start) start ;; stop) stop ;; status) status ;; restart) stop; start ;;
  *) echo "usage: $0 start|stop|status|restart"; exit 1 ;;
esac
