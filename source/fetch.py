#!/usr/bin/env python3
"""Live ingest. Run from cron at 2,17,32,47 * * * *.

1. Read lastupdate.txt (English feed only) -> newest GKG file (+ md5).
2. Gap-fill: every 15-min file of the enabled feeds in the last 24 h that is not
   'ok' in ingest_log (URLs derived from timestamps; no masterfilelist download).
3. Download -> classify -> append Parquet -> ingest_log. Never crashes on a bad file.
"""
from __future__ import annotations

import argparse
import logging
import sys
from datetime import datetime, timedelta, timezone

import ingest as I

log = logging.getLogger("fetch")

MAX_ATTEMPTS = 12  # ~3 h of 15-min retries; translation files can be listed before they are downloadable


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--lookback-hours", type=float, default=24)
    ap.add_argument("--max-files", type=int, default=40, help="cap per run so a run stays well under 15 min")
    args = ap.parse_args(argv)
    I.setup_logging()

    with I.FileLock("fetch") as lock:
        if not lock.acquired:
            log.info("another fetch is running; exiting")
            return 0

        # Each feed is bounded by its own lastupdate (feeds enabled in ingest.FEEDS).
        latest: dict[str, str] = {}
        candidates: set[str] = set()
        for feed in I.FEEDS:
            try:
                url, md5 = I.read_lastupdate(feed)
                latest[url] = md5
                newest = I.parse_file_url(url)[0]
            except Exception as e:
                log.warning("lastupdate %s failed: %s", feed, e)
                newest = I.floor15(datetime.now(timezone.utc) - timedelta(minutes=30))
            start = newest - timedelta(hours=args.lookback_hours)
            candidates |= set(I.expected_urls(start, newest, [feed]))
        candidates |= set(latest)

        state = I.log_state(list(candidates))
        todo = [u for u in candidates
                if state.get(u, ("new", 0))[0] != "ok" and state.get(u, ("new", 0))[1] < MAX_ATTEMPTS]
        # newest first: the live file matters most; gap-fill the rest
        todo.sort(key=lambda u: I.parse_file_url(u)[0], reverse=True)
        todo = todo[: args.max_files]
        log.info("%d candidate files in window, %d to ingest", len(candidates), len(todo))

        results = []
        for u in todo:
            r = I.process_file(u, latest.get(u))
            results.append(r)
            log.info("%s %s in=%d kept_rows=%d %s", r["status"], u.rsplit("/", 1)[-1],
                     r["rows_in"], r["rows_kept"], r["error"] or "")
        I.log_results(results)

        con = I.connect()
        try:
            I.init_db(con)
            I.apply_views(con)
        finally:
            con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
