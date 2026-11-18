"""Shared I/O for fetch.py / backfill.py: download, parse, write Parquet, ingest_log.

Design notes
- Raw zips are never written to disk: downloaded into memory, streamed through
  the classifier line by line, then dropped.
- Each source file produces at most one Parquet part per date, with a
  deterministic name (part-<file_ts>-<feed>.parquet). Re-ingesting a file
  overwrites its own part, so ingestion is idempotent.
- The DuckDB file is opened only briefly (connect -> write log -> close), so
  fetch.py, backfill.py and alerts.py can run at the same time.
"""
from __future__ import annotations

import fcntl
import hashlib
import io
import logging
import os
import random
import re
import time
import zipfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq
import requests

import classify as C

PROJECT = Path(__file__).resolve().parent
DATA = PROJECT / "data"
EVENTS = DATA / "events"
DB_PATH = DATA / "gdelt.duckdb"
VIEWS_SQL = PROJECT / "views.sql"

BASE = "http://data.gdeltproject.org/gdeltv2/"
LASTUPDATE = {"en": BASE + "lastupdate.txt", "tr": BASE + "lastupdate-translation.txt"}
# Feeds actually ingested. English only: the translated feed ("tr") is deliberately off.
FEEDS = ("en",)
FEED_SUFFIX = {"en": ".gkg.csv.zip", "tr": ".translation.gkg.csv.zip"}
USER_AGENT = "gdelt-chokepoint-monitor/1.0 (python-requests)"

log = logging.getLogger("gdelt")

SCHEMA = pa.schema([
    ("gkg_record_id", pa.string()),
    ("ts", pa.timestamp("us", tz="UTC")),
    ("source", pa.string()),
    ("url", pa.string()),
    ("title", pa.string()),
    ("translated", pa.bool_()),
    ("tone", pa.float64()),
    ("zone", pa.string()),
    ("zone_group", pa.string()),
    ("zone_evidence", pa.string()),   # why the zone matched, e.g. "coord:Jeddah, Makkah, Saudi Arabia"
    ("market_bucket", pa.string()),
    ("matched_themes", pa.list_(pa.string())),
    ("matched_orgs", pa.list_(pa.string())),
    ("matched_keywords", pa.list_(pa.string())),
    ("amounts", pa.string()),
    ("dedup_key", pa.string()),
])


class NotFound(Exception):
    pass


def setup_logging(level=logging.INFO):
    logging.basicConfig(level=level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


# ------------------------------------------------------------------ URLs
def url_for(ts: datetime, feed: str) -> str:
    return BASE + ts.strftime("%Y%m%d%H%M%S") + FEED_SUFFIX[feed]


def parse_file_url(url: str) -> tuple[datetime, str]:
    m = re.search(r"/(\d{14})\.(translation\.)?gkg\.csv\.zip$", url)
    if not m:
        raise ValueError(f"not a GKG url: {url}")
    ts = datetime.strptime(m.group(1), "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc)
    return ts, ("tr" if m.group(2) else "en")


def floor15(dt: datetime) -> datetime:
    return dt.replace(minute=dt.minute - dt.minute % 15, second=0, microsecond=0)


def expected_urls(start: datetime, end: datetime, feeds=FEEDS) -> list[str]:
    """All 15-minute GKG file URLs with start <= ts <= end."""
    out, t = [], floor15(start)
    if t < start:
        t += timedelta(minutes=15)
    while t <= end:
        for f in feeds:
            out.append(url_for(t, f))
        t += timedelta(minutes=15)
    return out


# -------------------------------------------------------------- download
_session = None


def session() -> requests.Session:
    global _session
    if _session is None:
        _session = requests.Session()
        _session.headers["User-Agent"] = USER_AGENT
    return _session


def _https(url: str) -> str:
    # GDELT 301-redirects http -> https; skip the extra round trip.
    return "https://" + url[len("http://"):] if url.startswith("http://") else url


def http_get(url: str, retries: int = 4, timeout: int = 60) -> bytes:
    """GET with exponential backoff. 404 -> NotFound (no retry)."""
    last = None
    for attempt in range(retries):
        try:
            r = session().get(_https(url), timeout=timeout)
            if r.status_code == 404:
                raise NotFound(url)
            if r.status_code in (429,) or r.status_code >= 500:
                raise requests.HTTPError(f"HTTP {r.status_code}")
            r.raise_for_status()
            return r.content
        except NotFound:
            raise
        except (requests.RequestException, OSError) as e:
            last = e
            time.sleep(min(60, 2 ** attempt * 2) + random.random())
    raise RuntimeError(f"download failed after {retries} tries: {url}: {last}")


def read_lastupdate(feed: str) -> tuple[str, str]:
    """Return (gkg_url, md5) from lastupdate(-translation).txt."""
    txt = http_get(LASTUPDATE[feed], timeout=30).decode("utf-8", "replace")
    for line in txt.splitlines():
        parts = line.split()
        if len(parts) == 3 and parts[2].endswith(".gkg.csv.zip"):
            return parts[2], parts[1]
    raise RuntimeError(f"no gkg line in {LASTUPDATE[feed]}")


# --------------------------------------------------------------- process
def iter_lines(zip_bytes: bytes):
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        name = zf.namelist()[0]
        with zf.open(name) as fh:
            for line in io.TextIOWrapper(fh, encoding="utf-8", errors="replace", newline="\n"):
                yield line


def write_rows(rows: list[dict], file_ts: datetime, feed: str) -> list[Path]:
    """Write rows grouped by date into deterministic part files."""
    by_date = defaultdict(list)
    for r in rows:
        d = (r["ts"] or file_ts).strftime("%Y-%m-%d")
        by_date[d].append(r)
    paths = []
    for d, rs in by_date.items():
        rs.sort(key=lambda r: (r["zone"], r["market_bucket"]))
        table = pa.Table.from_pylist(rs, schema=SCHEMA)
        out_dir = EVENTS / f"date={d}"
        out_dir.mkdir(parents=True, exist_ok=True)
        final = out_dir / f"part-{file_ts:%Y%m%d%H%M%S}-{feed}.parquet"
        tmp = out_dir / f".{final.name}.tmp"
        pq.write_table(table, tmp, compression="zstd")
        os.replace(tmp, final)
        paths.append(final)
    return paths


_rules = None


def rules() -> C.Rules:
    global _rules
    if _rules is None:
        _rules = C.load_rules(PROJECT / "config")
    return _rules


def process_file(url: str, md5: str | None = None) -> dict:
    """Download + classify + write one GKG file. Never raises: returns a log dict."""
    file_ts, feed = parse_file_url(url)
    res = {"file_url": url, "feed": feed, "file_ts": file_ts, "rows_in": 0, "rows_kept": 0,
           "records_kept": 0, "status": "error", "error": None}
    try:
        data = http_get(url)
        if md5 and hashlib.md5(data).hexdigest() != md5:
            raise RuntimeError("md5 mismatch")
        R = rules()
        rows, seen = [], set()
        for line in iter_lines(data):
            res["rows_in"] += 1
            out = C.classify_line(line, R)
            if out and out[0]["gkg_record_id"] not in seen:
                seen.add(out[0]["gkg_record_id"])
                rows.extend(out)
        if rows:
            write_rows(rows, file_ts, feed)
        res.update(rows_kept=len(rows), records_kept=len(seen), status="ok")
    except NotFound:
        res.update(status="missing", error="404")
    except zipfile.BadZipFile as e:
        res.update(status="error", error=f"bad zip: {e}")
    except Exception as e:  # never crash the run
        res.update(status="error", error=f"{type(e).__name__}: {e}"[:500])
    return res


# ------------------------------------------------------------------ duckdb
def connect(retries: int = 30, read_only: bool = False) -> duckdb.DuckDBPyConnection:
    """Open the DuckDB file, retrying while another process holds the write lock."""
    DATA.mkdir(parents=True, exist_ok=True)
    for i in range(retries):
        try:
            con = duckdb.connect(str(DB_PATH), read_only=read_only)
            con.execute("SET TimeZone='UTC'")
            return con
        except duckdb.IOException:
            time.sleep(1 + random.random())
    raise RuntimeError("could not open DuckDB (locked)")


def init_db(con):
    con.execute("""
        CREATE TABLE IF NOT EXISTS ingest_log (
            file_url   VARCHAR PRIMARY KEY,
            feed       VARCHAR,
            file_ts    TIMESTAMP,
            ts         TIMESTAMP,      -- when we ingested it (UTC)
            rows_in    INTEGER,
            rows_kept  INTEGER,
            records_kept INTEGER,
            status     VARCHAR,        -- ok | missing | error
            error      VARCHAR,
            attempts   INTEGER
        )""")
    con.execute("""
        CREATE TABLE IF NOT EXISTS alerts_sent (
            date DATE, zone_group VARCHAR, market_bucket VARCHAR,
            n INTEGER, z DOUBLE, sent_at TIMESTAMP,
            PRIMARY KEY (date, zone_group, market_bucket)
        )""")


def apply_views(con):
    """(Re)create the views. Needs at least one Parquet file to exist."""
    if not any(EVENTS.glob("date=*/*.parquet")):
        return False
    cwd = os.getcwd()
    os.chdir(PROJECT)  # views.sql uses paths relative to the project root
    try:
        con.execute(VIEWS_SQL.read_text())
    finally:
        os.chdir(cwd)
    return True


def log_results(results: list[dict]):
    if not results:
        return
    con = connect()
    try:
        init_db(con)
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        con.executemany("""
            INSERT INTO ingest_log VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            ON CONFLICT (file_url) DO UPDATE SET
              ts = excluded.ts, rows_in = excluded.rows_in, rows_kept = excluded.rows_kept,
              records_kept = excluded.records_kept, status = excluded.status,
              error = excluded.error, attempts = ingest_log.attempts + 1
        """, [(r["file_url"], r["feed"], r["file_ts"].replace(tzinfo=None), now, r["rows_in"],
               r["rows_kept"], r["records_kept"], r["status"], r["error"]) for r in results])
    finally:
        con.close()


def log_state(urls: list[str] | None = None) -> dict[str, tuple[str, int]]:
    """{file_url: (status, attempts)} for all (or the given) URLs."""
    con = connect()
    try:
        init_db(con)
        rows = con.execute("SELECT file_url, status, attempts FROM ingest_log").fetchall()
    finally:
        con.close()
    st = {u: (s, a) for u, s, a in rows}
    if urls is not None:
        return {u: st[u] for u in urls if u in st}
    return st


# ------------------------------------------------------------------- lock
class FileLock:
    """Non-blocking exclusive lock; `acquired` is False if another run holds it."""

    def __init__(self, name: str):
        DATA.mkdir(parents=True, exist_ok=True)
        self.path = DATA / f"{name}.lock"
        self.fh = None
        self.acquired = False

    def __enter__(self):
        self.fh = open(self.path, "w")
        try:
            fcntl.flock(self.fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.fh.write(str(os.getpid()))
            self.fh.flush()
            self.acquired = True
        except BlockingIOError:
            self.acquired = False
        return self

    def __exit__(self, *exc):
        if self.fh:
            if self.acquired:
                fcntl.flock(self.fh, fcntl.LOCK_UN)
            self.fh.close()
