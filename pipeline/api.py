#!/usr/bin/env python3
"""HTTP API for the pipeline: the backend the frontend talks to. Local only by default.

The frontend never orchestrates anything. The pipeline runs on a schedule (deploy/),
and this API serves what it produced. Run:
    .venv/bin/uvicorn api:app --host 127.0.0.1 --port 8003      (from this folder)

Endpoints
    GET  /health
    POST /runs                         start a run in the background (409 if one is running)
    GET  /runs                         recorded runs, newest first
    GET  /runs/{run_id}                one run (includes queued/running runs of this process)
    GET  /runs/{run_id}/clusters       stored clusters
    GET  /runs/{run_id}/articles       fetched articles (text cut to 500 chars unless full=true)
    GET  /briefs/latest                newest brief with status ok  <- the frontend's main call
    GET  /briefs/{run_id}              one brief
    POST /briefs/{run_id}/regenerate   rebuild a brief from its saved input (no sampler rerun)
"""
from __future__ import annotations

import logging
import re
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from brief import regenerate_brief  # noqa: E402
from run import load_config, resolve_run, run_pipeline  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
RUN_ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")

CFG, STORE = load_config()
app = FastAPI(title="marketatlas pipeline API", version="1.0")
app.add_middleware(CORSMiddleware, allow_origins=CFG.get("api", {}).get("cors_origins", []),
                   allow_methods=["GET", "POST"], allow_headers=["*"])

_pool = ThreadPoolExecutor(max_workers=1)
_active: dict[str, dict] = {}   # runs started through this process and not yet recorded
_active_lock = threading.Lock()


class RunRequest(BaseModel):
    hours: float | None = Field(None, gt=0)
    start: str | None = Field(None, description="ISO 8601 UTC; with end, overrides hours")
    end: str | None = Field(None, description="ISO 8601 UTC; default: now, floored to 15 min")
    top_n: int | None = Field(None, ge=1)
    no_fetch: bool = False
    force: bool = Field(False, description="re-run the sampler even if this run_id already finished")


def _valid(run_id: str) -> str:
    if not RUN_ID_RE.match(run_id):
        raise HTTPException(404, "unknown run")
    return run_id


def _execute(r: dict, req: RunRequest) -> None:
    run_id = r["run_id"]
    try:
        with _active_lock:
            _active[run_id]["status"] = "running"
        rec = run_pipeline(CFG, STORE, r["start"], r["end"], run_id, r["top_n"],
                           no_fetch=req.no_fetch, force=req.force)
        if rec.get("status") == "locked":
            logging.error("run %s lost the lock to another run", run_id)
    except Exception:
        logging.exception("run %s crashed", run_id)
    finally:
        with _active_lock:
            _active.pop(run_id, None)


@app.get("/health")
def health() -> dict:
    return {"ok": True, "service": "pipeline"}


@app.post("/runs", status_code=202, summary="Start a run in the background")
def create_run(req: RunRequest | None = None) -> dict:
    req = req or RunRequest()
    try:
        r = resolve_run(CFG, req.hours, req.start, req.end, req.top_n)
    except ValueError as e:
        raise HTTPException(422, f"bad datetime: {e}")
    if r["start"] >= r["end"]:
        raise HTTPException(422, "start must be before end")
    with _active_lock:
        if _active or not STORE.lock_is_free():
            raise HTTPException(409, "a run is already active")
        _active[r["run_id"]] = {"run_id": r["run_id"], "status": "queued"}
    _pool.submit(_execute, r, req)
    return {"run_id": r["run_id"], "status": "queued"}


@app.get("/runs", summary="Recorded runs, newest first")
def list_runs(limit: int = Query(20, ge=1, le=200)) -> dict:
    with _active_lock:
        active = list(_active.values())
    return {"active": active, "runs": STORE.list_runs(limit)}


@app.get("/runs/{run_id}", summary="One run")
def get_run(run_id: str) -> dict:
    _valid(run_id)
    with _active_lock:
        if run_id in _active:
            return dict(_active[run_id])
    run = STORE.get_run(run_id)
    if run is None:
        raise HTTPException(404, "unknown run")
    return run


@app.get("/runs/{run_id}/clusters", summary="Stored clusters of a run")
def run_clusters(run_id: str) -> dict:
    if STORE.get_run(_valid(run_id)) is None:
        raise HTTPException(404, "unknown run")
    return {"run_id": run_id, "clusters": STORE.run_clusters(run_id)}


@app.get("/runs/{run_id}/articles", summary="Fetched articles of a run")
def run_articles(run_id: str, cluster_id: int | None = None, status: str | None = Query(None, description="ok | failed"),
                 full: bool = False) -> dict:
    if STORE.get_run(_valid(run_id)) is None:
        raise HTTPException(404, "unknown run")
    rows = STORE.run_articles(run_id, cluster_id, status, full)
    return {"run_id": run_id, "count": len(rows), "articles": rows}


@app.get("/briefs/latest", summary="Newest brief with status ok (the frontend's main call)")
def latest_brief() -> dict:
    b = STORE.latest_brief()
    if b is None:
        raise HTTPException(404, "no brief yet")
    return b


@app.get("/briefs/{run_id}", summary="One brief")
def get_brief(run_id: str) -> dict:
    b = STORE.read_brief(_valid(run_id))
    if b is None:
        raise HTTPException(404, "no brief for this run")
    return b


@app.post("/briefs/{run_id}/regenerate", summary="Rebuild a brief from its saved input")
def regenerate(run_id: str) -> dict:
    b = regenerate_brief(STORE, _valid(run_id), CFG["brief"])
    if b is None:
        raise HTTPException(404, "no saved brief input for this run")
    return b
