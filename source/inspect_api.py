"""Read-only diagnostics for the source module (dev side). Local only.

    GET /config/zones                       parsed config/zones.yaml
    GET /config/buckets                     parsed config/markets.yaml
    GET /stats/counts?by=...                distinct records per zone / zone_group / bucket / date / source
    GET /stats/themes                       most frequently matched GKG themes in the window
    GET /articles/{gkg_record_id}           every raw row of one record (why it matched)
    GET /ingest/log                         recent ingest_log rows

The stats endpoints filter exactly like /articles (shared helpers in events_query.py).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Literal

import duckdb
import yaml
from fastapi import APIRouter, HTTPException, Query

import events_query as Q
import ingest as I

router = APIRouter()
CONFIG_DIR = I.PROJECT / "config"
GROUP_COLUMN = {"zone": "zone", "zone_group": "zone_group", "bucket": "market_bucket",
                "date": "date", "source": "source"}


def _jsonable(v):
    if isinstance(v, datetime):
        return Q.iso(v if v.tzinfo else v.replace(tzinfo=timezone.utc))
    if isinstance(v, date):
        return v.isoformat()
    return v


def _query_events(sql: str, params: list) -> list[dict]:
    con = duckdb.connect()
    try:
        con.execute("SET TimeZone='UTC'")
        cur = con.execute(sql, params)
        cols = [c[0] for c in cur.description]
        return [{c: _jsonable(v) for c, v in zip(cols, r)} for r in cur.fetchall()]
    finally:
        con.close()


def _yaml(name: str) -> dict:
    p = CONFIG_DIR / name
    if not p.exists():
        raise HTTPException(404, f"{name} not found")
    return yaml.safe_load(p.read_text())


@router.get("/config/zones", summary="Zone rules (config/zones.yaml)")
def config_zones() -> dict:
    return _yaml("zones.yaml")


@router.get("/config/buckets", summary="Market bucket rules (config/markets.yaml)")
def config_buckets() -> dict:
    return _yaml("markets.yaml")


@router.get("/stats/counts", summary="Distinct records per group in a window")
def stats_counts(
    by: Literal["zone", "zone_group", "bucket", "date", "source"] = "zone",
    start: str | None = Query(None, description="ISO 8601 UTC, inclusive"),
    end: str | None = Query(None, description="ISO 8601 UTC, exclusive; default: now"),
    hours: float = Query(24, gt=0, le=24 * 60),
    zone_group: str | None = None,
    bucket: str | None = None,
    require_title: bool = True,
    limit: int = Query(200, ge=1, le=5000),
) -> dict:
    start_dt, end_dt = Q.window(start, end, hours)
    head = {"start": Q.iso(start_dt), "end": Q.iso(end_dt), "by": by}
    if not Q.has_data():
        return {**head, "groups": []}
    where, params = Q.where(start_dt, end_dt, zone_group, bucket, require_title)
    col = GROUP_COLUMN[by]
    rows = _query_events(f"""
        SELECT {col} AS key, count(DISTINCT gkg_record_id) AS count
        FROM read_parquet(?, hive_partitioning = true, union_by_name = true)
        WHERE {' AND '.join(where)}
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ?
    """, [Q.EVENTS_GLOB, *params, limit])
    return {**head, "groups": rows}


@router.get("/stats/themes", summary="Most frequently matched GKG themes in a window")
def stats_themes(
    start: str | None = None, end: str | None = None,
    hours: float = Query(24, gt=0, le=24 * 60),
    zone_group: str | None = None, bucket: str | None = None,
    limit: int = Query(50, ge=1, le=1000),
) -> dict:
    start_dt, end_dt = Q.window(start, end, hours)
    head = {"start": Q.iso(start_dt), "end": Q.iso(end_dt)}
    if not Q.has_data():
        return {**head, "themes": []}
    where, params = Q.where(start_dt, end_dt, zone_group, bucket)
    rows = _query_events(f"""
        SELECT theme, count(DISTINCT gkg_record_id) AS count
        FROM (SELECT gkg_record_id, unnest(matched_themes) AS theme
              FROM read_parquet(?, hive_partitioning = true, union_by_name = true)
              WHERE {' AND '.join(where)})
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ?
    """, [Q.EVENTS_GLOB, *params, limit])
    return {**head, "themes": rows}


@router.get("/articles/{gkg_record_id}", summary="Every raw row of one record (one per zone/bucket match)")
def article_rows(gkg_record_id: str) -> dict:
    if not Q.has_data():
        raise HTTPException(404, "unknown record")
    where, params = ["gkg_record_id = ?"], [gkg_record_id]
    try:  # record ids start with their timestamp (YYYYMMDDhhmmss): prune partitions, +-1 day for safety
        d = datetime.strptime(gkg_record_id[:8], "%Y%m%d").date()
        where.append("date BETWEEN ? AND ?")
        params += [d - timedelta(days=1), d + timedelta(days=1)]
    except ValueError:
        pass
    rows = _query_events(f"""
        SELECT * REPLACE (strftime(ts, '%Y-%m-%dT%H:%M:%SZ') AS ts)  -- avoids tz-aware values (need pytz)
        FROM read_parquet(?, hive_partitioning = true, union_by_name = true)
        WHERE {' AND '.join(where)} ORDER BY zone_group, zone, market_bucket
    """, [Q.EVENTS_GLOB, *params])
    if not rows:
        raise HTTPException(404, "unknown record")
    return {"gkg_record_id": gkg_record_id, "count": len(rows), "rows": rows}


@router.get("/ingest/log", summary="Recent ingest_log rows")
def ingest_log(hours: float = Query(24, gt=0, le=24 * 30),
               status: str | None = Query(None, description="ok | missing | error"),
               limit: int = Query(500, ge=1, le=5000)) -> dict:
    try:
        con = I.connect(retries=5, read_only=True)
    except RuntimeError:
        raise HTTPException(503, "database is locked; try again shortly")
    try:
        where, params = ["file_ts >= ?"], [datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=hours)]
        if status:
            where.append("status = ?")
            params.append(status)
        cur = con.execute(f"SELECT * FROM ingest_log WHERE {' AND '.join(where)} ORDER BY file_ts DESC LIMIT ?",
                          [*params, limit])
        cols = [c[0] for c in cur.description]
        rows = [{c: _jsonable(v) for c, v in zip(cols, r)} for r in cur.fetchall()]
    except duckdb.CatalogException:
        rows = []  # ingest_log not created yet
    finally:
        con.close()
    return {"count": len(rows), "rows": rows}
