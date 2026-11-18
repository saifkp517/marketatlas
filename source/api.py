#!/usr/bin/env python3
"""HTTP API for the GDELT source module (read-only). Local only, $0.

Run (from this folder, with the source venv):
    .venv/bin/uvicorn api:app --host 127.0.0.1 --port 8001

Endpoints
    GET /health     process is up
    GET /status     ingest freshness from ingest_log (503 if the DB is locked for too long)
    GET /articles   one row per article in a time window, English only, zones/buckets merged
    plus read-only diagnostics (/config/*, /stats/*, /articles/{id}, /ingest/log): see inspect_api.py

/articles is the one other modules use. A GKG record can sit in several zones and
buckets, so rows are collapsed to one per gkg_record_id; the zone groups, zones,
buckets, themes and orgs it matched come back as lists.
"""
from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import duckdb  # noqa: E402
from fastapi import FastAPI, HTTPException, Query  # noqa: E402

import events_query as Q  # noqa: E402
import ingest as I  # noqa: E402
from inspect_api import router as _inspect_router  # noqa: E402

app = FastAPI(title="marketatlas source API", version="1.0")

app.include_router(_inspect_router)
MAX_LIMIT = 50_000


@app.get("/health")
def health() -> dict:
    return {"ok": True, "service": "source"}


@app.get("/status")
def status() -> dict:
    try:
        con = I.connect(retries=5, read_only=True)
    except RuntimeError:
        raise HTTPException(503, "database is locked; try again shortly")
    try:
        newest = con.execute(
            "SELECT max(file_ts) FROM ingest_log WHERE status = 'ok' AND feed = 'en'").fetchone()[0]
        recent = con.execute(
            "SELECT status, count(*) FROM ingest_log WHERE file_ts >= ? GROUP BY 1",
            [datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=24)]).fetchall()
    finally:
        con.close()
    age = None
    if newest is not None:
        age = round((datetime.now(timezone.utc).replace(tzinfo=None) - newest).total_seconds() / 60, 1)
    return {
        "feeds": list(I.FEEDS),
        "newest_ok_file": Q.iso(newest.replace(tzinfo=timezone.utc)) if newest else None,
        "newest_age_minutes": age,
        "files_last_24h": {s: n for s, n in recent},
    }


@app.get("/articles")
def articles(
    start: str | None = Query(None, description="ISO 8601 UTC, inclusive"),
    end: str | None = Query(None, description="ISO 8601 UTC, exclusive; default: now"),
    hours: float = Query(24, gt=0, le=24 * 60, description="window length when start is omitted"),
    zone_group: str | None = None,
    bucket: str | None = Query(None, description="market bucket, e.g. crude_refined"),
    require_title: bool = True,
    limit: int = Query(MAX_LIMIT, ge=1, le=MAX_LIMIT),
) -> dict:
    start_dt, end_dt = Q.window(start, end, hours)
    if not Q.has_data():
        return {"start": Q.iso(start_dt), "end": Q.iso(end_dt), "count": 0, "articles": []}

    where, params = Q.where(start_dt, end_dt, zone_group, bucket, require_title)
    params.append(limit)

    sql = f"""
        SELECT gkg_record_id,
               strftime(any_value(ts), '%Y-%m-%dT%H:%M:%SZ') AS ts,
               any_value(source) AS source,
               any_value(url)    AS url,
               any_value(title)  AS title,
               any_value(tone)   AS tone,
               list_sort(list(DISTINCT zone_group))    AS zone_groups,
               list_sort(list(DISTINCT zone))          AS zones,
               list_sort(list(DISTINCT market_bucket)) AS buckets,
               list_sort(list_distinct(flatten(list(matched_themes)))) AS themes,
               list_sort(list_distinct(flatten(list(matched_orgs))))   AS orgs
        FROM read_parquet(?, hive_partitioning = true, union_by_name = true)
        WHERE {' AND '.join(where)}
        GROUP BY gkg_record_id
        ORDER BY any_value(ts), gkg_record_id
        LIMIT ?
    """
    con = duckdb.connect()
    try:
        con.execute("SET TimeZone='UTC'")
        cur = con.execute(sql, [Q.EVENTS_GLOB, *params])
        cols = [c[0] for c in cur.description]
        rows = [dict(zip(cols, r)) for r in cur.fetchall()]
    finally:
        con.close()
    return {"start": Q.iso(start_dt), "end": Q.iso(end_dt), "count": len(rows), "articles": rows}
