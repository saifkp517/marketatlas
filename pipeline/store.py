"""Storage: Parquet files + a small DuckDB catalog. Free, local.

    data/clusters/date=YYYY-MM-DD/<run_id>.parquet   one row per important cluster
    data/articles/date=YYYY-MM-DD/<run_id>.parquet   one row per attempted article URL (ok or failed)
    data/pipeline.duckdb                              runs table + views: clusters, articles, cluster_articles

date = the day the run's window ends. File names are the run_id, so re-running the
same run_id overwrites its own files (idempotent).
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq

CLUSTER_SCHEMA = pa.schema([
    ("run_id", pa.string()),
    ("window_start", pa.timestamp("us", tz="UTC")),
    ("window_end", pa.timestamp("us", tz="UTC")),
    ("rank", pa.int32()),
    ("cluster_id", pa.int32()),
    ("score", pa.float64()),
    ("keywords", pa.string()),
    ("size", pa.int32()),
    ("n_stories", pa.int32()),
    ("n_sources", pa.int32()),
    ("coherence", pa.float64()),
    ("velocity", pa.float64()),
    ("member_ids", pa.list_(pa.string())),   # gkg_record_id of every article in the cluster
    ("zone_groups", pa.list_(pa.string())),
    ("buckets", pa.list_(pa.string())),
])

ARTICLE_SCHEMA = pa.schema([
    ("run_id", pa.string()),
    ("cluster_id", pa.int32()),
    ("url_hash", pa.string()),
    ("url", pa.string()),
    ("gkg_record_id", pa.string()),
    ("source", pa.string()),
    ("headline", pa.string()),
    ("headline_ts", pa.timestamp("us", tz="UTC")),
    ("status", pa.string()),                  # ok | failed
    ("reason", pa.string()),                  # null when ok; else robots, blocked, http_404, timeout, too_short, ...
    ("title", pa.string()),
    ("text", pa.string()),
    ("published", pa.string()),
    ("n_chars", pa.int32()),
    ("fetched_at", pa.timestamp("us")),
    ("reused", pa.bool_()),                   # text copied from an earlier run, not fetched again
])


def _write(table: pa.Table, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    pq.write_table(table, tmp, compression="zstd")
    os.replace(tmp, path)


class Store:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.db_path = self.root / "pipeline.duckdb"

    def _glob(self, kind: str) -> str:
        return str(self.root / kind / "date=*" / "*.parquet")

    def has(self, kind: str) -> bool:
        return any((self.root / kind).glob("date=*/*.parquet"))

    # ------------------------------------------------------------- writes
    def write_clusters(self, run_id: str, day: str, rows: list[dict]) -> Path:
        path = self.root / "clusters" / f"date={day}" / f"{run_id}.parquet"
        _write(pa.Table.from_pylist(rows, schema=CLUSTER_SCHEMA), path)
        return path

    def write_articles(self, run_id: str, day: str, rows: list[dict]) -> Path:
        path = self.root / "articles" / f"date={day}" / f"{run_id}.parquet"
        _write(pa.Table.from_pylist(rows, schema=ARTICLE_SCHEMA), path)
        return path

    # -------------------------------------------------------------- reads
    def cached_ok(self, hashes: list[str], exclude_run: str | None = None) -> dict[str, dict]:
        """Successfully fetched articles from earlier runs, keyed by url_hash (newest wins)."""
        if not hashes or not self.has("articles"):
            return {}
        con = duckdb.connect()
        try:
            cur = con.execute(
                "SELECT * FROM read_parquet(?, union_by_name = true) "
                "WHERE status = 'ok' AND url_hash IN (SELECT unnest(?)) AND run_id <> ? "
                "ORDER BY fetched_at", [self._glob("articles"), hashes, exclude_run or ""])
            cols = [c[0] for c in cur.description]
            return {r[cols.index("url_hash")]: dict(zip(cols, r)) for r in cur.fetchall()}
        finally:
            con.close()

    # ------------------------------------------------------------ catalog
    def record_run(self, run: dict) -> None:
        con = duckdb.connect(str(self.db_path))
        try:
            con.execute("""
                CREATE TABLE IF NOT EXISTS runs (
                    run_id VARCHAR PRIMARY KEY, status VARCHAR, window_start TIMESTAMPTZ, window_end TIMESTAMPTZ,
                    n_articles INTEGER, n_clusters INTEGER, n_fetch_ok INTEGER, n_fetch_failed INTEGER,
                    started_at TIMESTAMP, finished_at TIMESTAMP, seconds DOUBLE, note VARCHAR)""")
            cols = ["run_id", "status", "window_start", "window_end", "n_articles", "n_clusters",
                    "n_fetch_ok", "n_fetch_failed", "started_at", "finished_at", "seconds", "note"]
            con.execute(f"INSERT OR REPLACE INTO runs ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                        [run.get(c) for c in cols])
            self._views(con)
        finally:
            con.close()

    def _views(self, con) -> None:
        if self.has("clusters"):
            con.execute(f"CREATE OR REPLACE VIEW clusters AS SELECT * FROM "
                        f"read_parquet('{self._glob('clusters')}', hive_partitioning = true, union_by_name = true)")
        if self.has("articles"):
            con.execute(f"CREATE OR REPLACE VIEW articles AS SELECT * FROM "
                        f"read_parquet('{self._glob('articles')}', hive_partitioning = true, union_by_name = true)")
        if self.has("clusters") and self.has("articles"):
            con.execute("""
                CREATE OR REPLACE VIEW cluster_articles AS
                SELECT c.run_id, c.rank, c.cluster_id, c.keywords, c.score,
                       a.url, a.source, a.headline, a.title, a.text, a.published, a.status, a.reason
                FROM clusters c JOIN articles a USING (run_id, cluster_id)""")

    # ------------------------------------------------------------- briefs
    def _brief_path(self, run_id: str, suffix: str = "") -> Path:
        return self.root / "briefs" / f"{run_id}{suffix}.json"

    def _write_json(self, path: Path, obj: dict) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(obj, indent=2, ensure_ascii=False))
        os.replace(tmp, path)

    def write_brief_input(self, run_id: str, obj: dict) -> None:
        self._write_json(self._brief_path(run_id, ".input"), obj)

    def write_brief(self, run_id: str, obj: dict) -> None:
        self._write_json(self._brief_path(run_id), obj)

    def read_brief_input(self, run_id: str) -> dict | None:
        p = self._brief_path(run_id, ".input")
        return json.loads(p.read_text()) if p.exists() else None

    def read_brief(self, run_id: str) -> dict | None:
        p = self._brief_path(run_id)
        return json.loads(p.read_text()) if p.exists() else None

    def latest_brief(self) -> dict | None:
        """Newest brief (by generated_at) whose status is ok."""
        best = None
        for p in (self.root / "briefs").glob("*.json"):
            if p.name.endswith(".input.json"):
                continue
            b = json.loads(p.read_text())
            if b.get("status") == "ok" and (best is None or b["generated_at"] > best["generated_at"]):
                best = b
        return best

    # ------------------------------------------------------ read-only API reads
    def lock_is_free(self) -> bool:
        import fcntl
        with open(self.root / ".lock", "w") as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return True
            except BlockingIOError:
                return False

    def _rows(self, sql: str, params: list, db: bool = False) -> list[dict]:
        con = duckdb.connect(str(self.db_path), read_only=True) if db else duckdb.connect()
        try:
            con.execute("SET TimeZone='UTC'")
            cur = con.execute(sql, params)
            cols = [c[0] for c in cur.description]
            return [{c: _json(v) for c, v in zip(cols, r)} for r in cur.fetchall()]
        finally:
            con.close()

    def list_runs(self, limit: int = 20) -> list[dict]:
        if not self.db_path.exists():
            return []
        try:
            return self._rows("SELECT * FROM runs ORDER BY started_at DESC LIMIT ?", [limit], db=True)
        except duckdb.CatalogException:
            return []

    def get_run(self, run_id: str) -> dict | None:
        if not self.db_path.exists():
            return None
        try:
            rows = self._rows("SELECT * FROM runs WHERE run_id = ?", [run_id], db=True)
        except duckdb.CatalogException:
            return None
        return rows[0] if rows else None

    def run_clusters(self, run_id: str) -> list[dict]:
        if not self.has("clusters"):
            return []
        return self._rows("SELECT * FROM read_parquet(?, hive_partitioning = true, union_by_name = true) "
                          "WHERE run_id = ? ORDER BY rank", [self._glob("clusters"), run_id])

    def run_articles(self, run_id: str, cluster_id: int | None = None, status: str | None = None,
                     full: bool = False) -> list[dict]:
        if not self.has("articles"):
            return []
        where, params = ["run_id = ?"], [run_id]
        if cluster_id is not None:
            where.append("cluster_id = ?")
            params.append(cluster_id)
        if status:
            where.append("status = ?")
            params.append(status)
        cols = "*" if full else "* REPLACE (left(text, 500) AS text)"
        return self._rows(f"SELECT {cols} FROM read_parquet(?, hive_partitioning = true, "
                          f"union_by_name = true) WHERE {' AND '.join(where)} ORDER BY cluster_id, url",
                          [self._glob("articles"), *params])


def _json(v):
    if isinstance(v, datetime):
        return v.isoformat() + ("Z" if v.tzinfo is None else "")
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return v


def now_utc() -> datetime:
    return datetime.now(timezone.utc)
