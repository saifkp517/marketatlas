#!/usr/bin/env python3
"""HTTP API for the sampler module. Local only, $0.

A thin wrapper: it never reimplements the sampler. A run writes the posted
headlines to CSV and calls pipeline.py exactly as you would by hand, then
reads back the files that pipeline.py wrote (clusters.csv, stories.csv,
headlines.csv, representatives.json). Nothing in the existing scripts changed.

Run (from this folder, with the sampler venv):
    venv/bin/uvicorn api:app --host 127.0.0.1 --port 8002

Endpoints
    GET  /health
    POST /runs                   start a run (async); same run_id twice returns the finished one
    GET  /runs/{run_id}          status: queued | running | done | failed (+ current step)
    GET  /runs/{run_id}/clusters ranked important clusters with member ids and representatives
    plus read-only inspection endpoints (distances, pairs, noise, log, config): see inspect_api.py

Each posted headline carries an `id` chosen by the caller. It rides through the
sampler untouched, so clusters come back as lists of the caller's own ids.
Runs execute one at a time (torch + UMAP are memory hungry); extra runs queue.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, Field

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from coherence import load_config  # noqa: E402
RUNS = HERE / "runs"
RUN_ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")

app = FastAPI(title="marketatlas sampler API", version="1.0")
_pool = ThreadPoolExecutor(max_workers=1)
_lock = threading.Lock()


class Headline(BaseModel):
    id: str = Field(min_length=1)
    headline: str = Field(min_length=1)
    source: str = ""
    timestamp: str = Field(description="ISO 8601 UTC with time of day, e.g. 2026-11-13T11:42:00Z")


class RunRequest(BaseModel):
    run_id: str | None = Field(None, description="optional; letters, digits, _ . - (max 64)")
    headlines: list[Headline] = Field(min_length=2)
    window_hours: float | None = Field(None, gt=0, description="velocity window; default: whole span")
    min_cluster_size: int | None = Field(None, ge=2, description="fixed value; default: auto rule")
    force: bool = Field(False, description="re-run even if run_id already finished")


# ------------------------------------------------------------------ state
def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _state_path(run_id: str) -> Path:
    return RUNS / run_id / "state.json"


def _read_state(run_id: str) -> dict | None:
    p = _state_path(run_id)
    if not p.exists():
        return None
    return json.loads(p.read_text())


def _write_state(run_id: str, **changes) -> dict:
    with _lock:
        st = _read_state(run_id) or {}
        st.update(changes)
        _state_path(run_id).write_text(json.dumps(st, indent=2))
        return st


def _current_step(run_id: str) -> str | None:
    log = RUNS / run_id / "pipeline.log"
    if not log.exists():
        return None
    steps = re.findall(r"^=== (\S+) ===", log.read_text(errors="replace"), flags=re.M)
    return steps[-1] if steps else None


def _execute(run_id: str, req: RunRequest) -> None:
    d = RUNS / run_id
    try:
        _write_state(run_id, status="running", started_at=_now())
        inp = d / "input.csv"
        pd.DataFrame([h.model_dump() for h in req.headlines]).to_csv(inp, index=False)
        cmd = [sys.executable, str(HERE / "pipeline.py"), str(inp), "--out-dir", str(d / "out")]
        if req.window_hours:
            cmd += ["--window-hours", str(req.window_hours)]
        if req.min_cluster_size:
            cmd += ["--min-cluster-size", str(req.min_cluster_size)]
        with open(d / "pipeline.log", "w") as log:
            proc = subprocess.run(cmd, cwd=HERE, stdout=log, stderr=subprocess.STDOUT)
        if proc.returncode != 0:
            tail = (d / "pipeline.log").read_text(errors="replace").strip().splitlines()[-8:]
            raise RuntimeError(f"pipeline.py exit {proc.returncode}: " + " | ".join(tail))
        stories = pd.read_csv(d / "out" / "stories.csv")
        _write_state(run_id, status="done", finished_at=_now(), n_stories=int(len(stories)),
                     n_noise_stories=int((stories["cluster_id"] < 0).sum()))
    except Exception as e:  # a failed run must never kill the worker
        _write_state(run_id, status="failed", finished_at=_now(), error=f"{type(e).__name__}: {e}"[:1000])


# --------------------------------------------------------------- endpoints
@app.get("/health")
def health() -> dict:
    return {"ok": True, "service": "sampler"}


@app.post("/runs", status_code=202)
def create_run(req: RunRequest) -> dict:
    run_id = req.run_id or datetime.now(timezone.utc).strftime("run-%Y%m%dT%H%M%S")
    if not RUN_ID_RE.match(run_id):
        raise HTTPException(422, "run_id must match [A-Za-z0-9_.-]{1,64}")
    old = _read_state(run_id)
    if old and not req.force:
        if old["status"] in ("queued", "running", "done"):
            return {"run_id": run_id, "status": old["status"], "reused": True}
    (RUNS / run_id).mkdir(parents=True, exist_ok=True)
    _write_state(run_id, status="queued", created_at=_now(), n_input=len(req.headlines),
                 started_at=None, finished_at=None, error=None)
    _pool.submit(_execute, run_id, req)
    return {"run_id": run_id, "status": "queued", "reused": False}


@app.get("/runs/{run_id}")
def get_run(run_id: str) -> dict:
    st = _read_state(run_id) if RUN_ID_RE.match(run_id) else None
    if st is None:
        raise HTTPException(404, "unknown run")
    if st["status"] == "running":
        st = {**st, "step": _current_step(run_id)}
    return st


@app.get("/runs/{run_id}/clusters")
def get_clusters(run_id: str, limit: int | None = Query(None, ge=1)) -> dict:
    st = _read_state(run_id) if RUN_ID_RE.match(run_id) else None
    if st is None:
        raise HTTPException(404, "unknown run")
    if st["status"] != "done":
        raise HTTPException(409, f"run is {st['status']}")
    out = RUNS / run_id / "out"
    top_n = limit or load_config()["output"]["top_n"]

    clusters = pd.read_csv(out / "clusters.csv").head(top_n)
    stories = pd.read_csv(out / "stories.csv")
    rows = pd.read_csv(out / "headlines.csv", dtype={"id": str})
    reps = {r["cluster_id"]: r for r in json.loads((out / "representatives.json").read_text())}

    ids_by_story = rows.groupby("story_id")["id"].apply(list).to_dict()
    result = []
    for _, c in clusters.iterrows():
        cid = int(c["cluster_id"])
        members = stories[stories["cluster_id"] == cid]
        member_ids = [i for s in members["story_id"] for i in ids_by_story.get(s, [])]
        first_id = {h: ids_by_story[s][0] for h, s in zip(members["headline"], members["story_id"])}
        result.append({
            "rank": int(c["rank"]),
            "cluster_id": cid,
            "score": float(c["score"]),
            "keywords": c["keywords"],
            "size": int(c["size"]),
            "n_stories": int(c["n_stories"]),
            "n_sources": int(c["n_sources"]),
            "coherence": round(float(c["coherence_raw"]), 3),
            "velocity": round(float(c["velocity_raw"]), 3),
            "member_ids": member_ids,
            "representatives": [
                {"id": first_id.get(h["text"]), "text": h["text"], "sources": h["sources"],
                 "dup_count": h["dup_count"], "similarity": h["similarity"]}
                for h in reps.get(cid, {}).get("headlines", [])
            ],
        })
    return {
        "run_id": run_id,
        "n_input": st["n_input"],
        "n_stories": st["n_stories"],
        "n_noise_stories": st["n_noise_stories"],
        "clusters": result,
    }


from inspect_api import router as _inspect_router  # noqa: E402  (imports api lazily; keep at the bottom)

app.include_router(_inspect_router)
