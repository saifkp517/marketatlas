"""Tests for the read-only diagnostics endpoints, on a tiny synthetic Parquet store."""
import sys
from datetime import datetime, timezone
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import api  # noqa: E402
import events_query as Q  # noqa: E402
import ingest as I  # noqa: E402


def row(rid, ts, zone, group, bucket, themes, title="A title", translated=False):
    return {"gkg_record_id": rid, "ts": ts, "source": "example.com", "url": f"https://example.com/{rid}",
            "title": title, "translated": translated, "tone": -1.0, "zone": zone, "zone_group": group,
            "zone_evidence": "name", "market_bucket": bucket, "matched_themes": themes,
            "matched_orgs": [], "matched_keywords": [], "amounts": "", "dedup_key": rid}


@pytest.fixture
def client(tmp_path, monkeypatch):
    t = lambda h: datetime(2026, 11, 15, h, 0, tzinfo=timezone.utc)  # noqa: E731
    rows = [
        row("20261115010000-1", t(1), "hormuz", "gulf", "risk", ["MARITIME", "KILL"]),
        row("20261115010000-1", t(1), "hormuz", "gulf", "crude_refined", ["MARITIME"]),  # same record, 2nd bucket
        row("20261115020000-2", t(2), "red_sea", "red_sea", "risk", ["MARITIME"]),
        row("20261115030000-3", t(3), "hormuz", "gulf", "risk", ["KILL"], translated=True),  # hidden: not English
        row("20261115040000-4", t(4), "hormuz", "gulf", "risk", ["KILL"], title=""),         # hidden: no title
    ]
    events = tmp_path / "events"
    (events / "date=2026-11-15").mkdir(parents=True)
    pq.write_table(pa.Table.from_pylist(rows, schema=I.SCHEMA), events / "date=2026-11-15" / "part-1.parquet")
    monkeypatch.setattr(I, "EVENTS", events)
    monkeypatch.setattr(Q, "EVENTS_GLOB", str(events / "date=*" / "*.parquet"))
    return TestClient(api.app)


W = "start=2026-11-15T00:00:00Z&end=2026-11-16T00:00:00Z"


def test_counts_by_zone_and_bucket(client):
    zones = {g["key"]: g["count"] for g in client.get(f"/stats/counts?by=zone&{W}").json()["groups"]}
    assert zones == {"hormuz": 1, "red_sea": 1}  # record -1 counted once despite two rows
    buckets = {g["key"]: g["count"] for g in client.get(f"/stats/counts?by=bucket&{W}").json()["groups"]}
    assert buckets == {"risk": 2, "crude_refined": 1}


def test_counts_match_articles(client):
    n = client.get(f"/articles?{W}").json()["count"]
    assert n == sum(g["count"] for g in client.get(f"/stats/counts?by=date&{W}").json()["groups"]) == 2


def test_themes(client):
    t = {x["theme"]: x["count"] for x in client.get(f"/stats/themes?{W}").json()["themes"]}
    assert t == {"MARITIME": 2, "KILL": 1}


def test_record_lookup_includes_hidden_rows(client):
    j = client.get("/articles/20261115010000-1").json()
    assert j["count"] == 2 and {r["market_bucket"] for r in j["rows"]} == {"risk", "crude_refined"}
    assert client.get("/articles/20261115030000-3").json()["rows"][0]["translated"] is True
    assert client.get("/articles/nope").status_code == 404


def test_config_endpoints(client):
    assert "zones" in client.get("/config/zones").json()
    assert "buckets" in client.get("/config/buckets").json()


def test_bad_window(client):
    assert client.get("/stats/counts?start=2026-11-16T00:00:00Z&end=2026-11-15T00:00:00Z").status_code == 422
