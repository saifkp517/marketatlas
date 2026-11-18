import fcntl
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import api  # noqa: E402
from store import Store  # noqa: E402

T0 = datetime(2026, 11, 14, tzinfo=timezone.utc)


@pytest.fixture
def client(tmp_path, monkeypatch):
    st = Store(tmp_path)
    st.write_clusters("r1", "2026-11-14", [{
        "run_id": "r1", "window_start": T0, "window_end": T0, "rank": 1, "cluster_id": 7, "score": 0.9,
        "keywords": "hormuz", "size": 5, "n_stories": 3, "n_sources": 2, "coherence": 0.8, "velocity": 0.0,
        "member_ids": ["a"], "zone_groups": ["gulf"], "buckets": ["risk"]}])
    st.write_articles("r1", "2026-11-14", [{
        "run_id": "r1", "cluster_id": 7, "url_hash": "h", "url": "https://x/1", "gkg_record_id": "a",
        "source": "x", "headline": "H", "headline_ts": T0, "status": "ok", "reason": None, "title": "T",
        "text": "z" * 900, "published": None, "n_chars": 900, "fetched_at": datetime(2026, 11, 14), "reused": False}])
    st.record_run({"run_id": "r1", "status": "ok", "window_start": T0, "window_end": T0, "n_articles": 50,
                   "n_clusters": 1, "n_fetch_ok": 1, "n_fetch_failed": 0,
                   "started_at": datetime(2026, 11, 14), "finished_at": datetime(2026, 11, 14), "seconds": 1.0, "note": None})
    st.write_brief("r1", {"run_id": "r1", "status": "ok", "generated_at": "2026-11-14T00:05:00Z", "stories": []})
    st.write_brief("r0", {"run_id": "r0", "status": "failed", "generated_at": "2026-11-14T01:00:00Z", "stories": []})
    monkeypatch.setattr(api, "STORE", st)
    api._active.clear()
    return TestClient(api.app)


def test_briefs(client):
    assert client.get("/briefs/latest").json()["run_id"] == "r1"   # r0 is newer but failed
    assert client.get("/briefs/r0").json()["status"] == "failed"
    assert client.get("/briefs/nope").status_code == 404
    assert client.post("/briefs/nope/regenerate").status_code == 404


def test_latest_brief_404_when_none(tmp_path, monkeypatch):
    monkeypatch.setattr(api, "STORE", Store(tmp_path))
    assert TestClient(api.app).get("/briefs/latest").status_code == 404


def test_runs_clusters_articles(client):
    assert [r["run_id"] for r in client.get("/runs").json()["runs"]] == ["r1"]
    assert client.get("/runs/r1").json()["n_articles"] == 50
    assert client.get("/runs/nope").status_code == 404
    assert client.get("/runs/r1/clusters").json()["clusters"][0]["keywords"] == "hormuz"
    short = client.get("/runs/r1/articles").json()["articles"][0]
    assert len(short["text"]) == 500
    assert len(client.get("/runs/r1/articles?full=true").json()["articles"][0]["text"]) == 900
    assert client.get("/runs/r1/articles?status=failed").json()["count"] == 0
    assert client.get("/runs/r1/articles?cluster_id=7").json()["count"] == 1


def test_post_runs_409_when_lock_held(client, tmp_path):
    with open(tmp_path / ".lock", "w") as f:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert client.post("/runs", json={"hours": 1}).status_code == 409
    assert client.post("/runs", json={"start": "2026-11-15T00:00:00Z", "end": "2026-11-14T00:00:00Z"}).status_code == 422


def test_cors_header(client):
    r = client.get("/briefs/latest", headers={"Origin": "http://localhost:5173"})
    assert r.headers.get("access-control-allow-origin") == "http://localhost:5173"
