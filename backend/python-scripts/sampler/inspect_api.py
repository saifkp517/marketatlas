"""Read-only inspection endpoints for the sampler (dev / diagnostics only).

Included by api.py (at the bottom, because it reads api.RUNS lazily so tests can swap it).

    GET /runs                                  every run folder, newest first
    GET /runs/{id}/clusters/distances          groups of clusters within max_distance of each other (merge candidates)
    GET /runs/{id}/clusters/{cluster_id}       one cluster: all columns, stories, representatives
    GET /runs/{id}/noise                       stories HDBSCAN left unclustered
    GET /runs/{id}/log                         pipeline.log as text
    GET /config                                the config.toml currently loaded
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import PlainTextResponse

import run_inspect as R
from coherence import load_config

RUN_ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
router = APIRouter()


def _runs() -> Path:
    import api  # lazy: api imports this module
    return api.RUNS


def _state(run_id: str) -> dict:
    p = _runs() / run_id / "state.json" if RUN_ID_RE.match(run_id) else None
    if p is None or not p.exists():
        raise HTTPException(404, "unknown run")
    return json.loads(p.read_text())


def _done(run_id: str) -> R.Run:
    st = _state(run_id)
    if st["status"] != "done":
        raise HTTPException(409, f"run is {st['status']}")
    return R.load_run(_runs() / run_id)


@router.get("/runs", summary="List every run, newest first")
def list_runs() -> list[dict]:
    return R.list_runs(_runs())


@router.get("/runs/{run_id}/clusters/distances",
            summary="Groups of clusters whose centroids are within max_distance of each other")
def cluster_distances(run_id: str,
                      max_distance: float = Query(..., ge=0, le=2, description="cosine distance; 0 = same topic"),
                      headlines: int = Query(3, ge=1, le=10, description="headlines shown per cluster")) -> dict:
    return R.close_groups(_done(run_id), max_distance, headlines)


@router.get("/runs/{run_id}/clusters/{cluster_id}", summary="One cluster in full")
def cluster_detail(run_id: str, cluster_id: int) -> dict:
    d = R.cluster_detail(_done(run_id), cluster_id)
    if d is None:
        raise HTTPException(404, "unknown cluster")
    return d


@router.get("/runs/{run_id}/noise", summary="Stories left unclustered")
def run_noise(run_id: str, limit: int = Query(100, ge=1, le=5000)) -> dict:
    return R.noise(_done(run_id), limit)


@router.get("/runs/{run_id}/log", response_class=PlainTextResponse, summary="pipeline.log")
def run_log(run_id: str) -> str:
    _state(run_id)
    log = _runs() / run_id / "pipeline.log"
    if not log.exists():
        raise HTTPException(404, "no log yet")
    return log.read_text(errors="replace")


@router.get("/config", summary="config.toml as loaded")
def config() -> dict:
    return load_config()
