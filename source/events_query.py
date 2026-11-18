"""Shared window parsing and WHERE-building for every endpoint that reads the events Parquet.

/articles and the /stats/* endpoints use the same helpers, so they always filter
identically: English only, [start, end) window, optional zone_group / bucket / title.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

import ingest as I

EVENTS_GLOB = str(I.EVENTS / "date=*" / "*.parquet")


def parse_dt(s: str, name: str) -> datetime:
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(422, f"{name}: not an ISO 8601 datetime: {s!r}")
    return d.replace(tzinfo=timezone.utc) if d.tzinfo is None else d.astimezone(timezone.utc)


def iso(d: datetime) -> str:
    return d.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def window(start: str | None, end: str | None, hours: float) -> tuple[datetime, datetime]:
    end_dt = parse_dt(end, "end") if end else datetime.now(timezone.utc)
    start_dt = parse_dt(start, "start") if start else end_dt - timedelta(hours=hours)
    if start_dt >= end_dt:
        raise HTTPException(422, "start must be before end")
    return start_dt, end_dt


def has_data() -> bool:
    return any(I.EVENTS.glob("date=*/*.parquet"))


def where(start_dt: datetime, end_dt: datetime, zone_group: str | None = None,
          bucket: str | None = None, require_title: bool = True) -> tuple[list[str], list]:
    clauses = ["NOT coalesce(translated, false)", "ts >= ?", "ts < ?", "date BETWEEN ? AND ?"]
    params: list = [start_dt, end_dt, start_dt.date(), end_dt.date()]
    if zone_group:
        clauses.append("zone_group = ?")
        params.append(zone_group)
    if bucket:
        clauses.append("market_bucket = ?")
        params.append(bucket)
    if require_title:
        clauses.append("coalesce(trim(title), '') <> ''")
    return clauses, params
