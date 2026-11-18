#!/usr/bin/env python3
"""Merge each finished day's small 15-min Parquet parts into one file.

A day is "finished" once it is at least `--grace-hours` past its end (UTC).
Late gap-filled parts for an old day are merged on the next run.
Rows are deduplicated on (gkg_record_id, zone, market_bucket) and sorted by
(zone, market_bucket).
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
from datetime import datetime, timedelta, timezone

import duckdb

import ingest as I

log = logging.getLogger("compact")


def compact_day(day_dir) -> int:
    parts = sorted(p for p in day_dir.glob("*.parquet"))
    if len(parts) <= 1:
        return 0
    date = day_dir.name.split("=", 1)[1]
    tmp = day_dir / f".compacted-{date}.parquet.tmp"
    final = day_dir / f"compacted-{date}.parquet"
    files = ", ".join(f"'{p.as_posix()}'" for p in parts)
    con = duckdb.connect()  # in-memory: does not touch gdelt.duckdb
    try:
        con.execute(f"""
            COPY (
              SELECT * FROM read_parquet([{files}], union_by_name=true)
              QUALIFY row_number() OVER (PARTITION BY gkg_record_id, zone, market_bucket ORDER BY ts) = 1
              ORDER BY zone, market_bucket, ts
            ) TO '{tmp.as_posix()}' (FORMAT parquet, COMPRESSION zstd)
        """)
    finally:
        con.close()
    os.replace(tmp, final)
    for p in parts:
        if p != final:
            p.unlink(missing_ok=True)
    return len(parts)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--grace-hours", type=float, default=2.0)
    args = ap.parse_args(argv)
    I.setup_logging()
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=args.grace_hours)).date()
    with I.FileLock("compact") as lock:
        if not lock.acquired:
            log.info("another compact is running")
            return 0
        for d in sorted(I.EVENTS.glob("date=*")):
            day = datetime.strptime(d.name[5:], "%Y-%m-%d").date()
            if day >= cutoff:
                continue
            n = compact_day(d)
            if n:
                log.info("%s: merged %d parts", d.name, n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
