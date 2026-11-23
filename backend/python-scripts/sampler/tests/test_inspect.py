import json

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

import api
import run_inspect as R
from coherence import centroid


def _unit(v):
    v = np.asarray(v, dtype=np.float32)
    return v / np.linalg.norm(v)


def make_run(runs_dir, run_id="r1", status="done"):
    d = runs_dir / run_id
    (d / "out").mkdir(parents=True)
    # clusters 10 and 11 nearly identical, cluster 12 far away; story 6 is noise
    emb = np.vstack([
        _unit([1, 0.00, 0, 0]), _unit([1, 0.02, 0, 0]),   # cluster 10
        _unit([1, 0.05, 0, 0]), _unit([1, 0.07, 0, 0]),   # cluster 11
        _unit([0, 0, 1, 0]), _unit([0, 0, 1, 0.05]),      # cluster 12
        _unit([0, 0, 0, 1]),                              # noise
    ])
    np.save(d / "out" / "embeddings.npy", emb)
    pd.DataFrame({
        "story_id": range(7), "leader_row": range(7),
        "headline": [f"story {i}" for i in range(7)],
        "dup_count": [2, 1, 1, 1, 3, 1, 1], "sources": ["a"] * 7, "n_sources": [1] * 7,
        "cluster_id": [10, 10, 11, 11, 12, 12, -1],
    }).to_csv(d / "out" / "stories.csv", index=False)
    pd.DataFrame({
        "rank": [1, 2, 3], "cluster_id": [10, 11, 12], "keywords": ["alpha", "beta", "gamma"],
        "size": [3, 2, 4], "n_sources": [1, 1, 1], "coherence_raw": [0.9, 0.9, 0.9],
    }).to_csv(d / "out" / "clusters.csv", index=False)
    (d / "out" / "representatives.json").write_text(json.dumps(
        [{"rank": 1, "cluster_id": 10, "headlines": [{"text": "story 0"}]}]))
    (d / "pipeline.log").write_text("=== embed ===\ndone\n")
    (d / "state.json").write_text(json.dumps(
        {"status": status, "created_at": "2026-11-15T09:00:00Z", "n_input": 7, "n_stories": 7}))
    return d


@pytest.fixture
def client(tmp_path, monkeypatch):
    make_run(tmp_path)
    make_run(tmp_path, "running-run", status="running")
    monkeypatch.setattr(api, "RUNS", tmp_path)
    return TestClient(api.app)


def test_close_groups_link_near_clusters_only(client):
    j = client.get("/runs/r1/clusters/distances?max_distance=0.05").json()
    assert j["n_clusters_compared"] == 3 and j["n_groups"] == 1
    g = j["groups"][0]
    assert [c["cluster_id"] for c in g["clusters"]] == [10, 11]
    assert g["pairs"][0]["distance"] < 0.05 and g["closest"] == g["pairs"][0]["distance"]
    assert g["clusters"][0]["headlines"][0] == "story 0"  # closest to centroid first


def test_close_groups_chain_and_none(client):
    assert client.get("/runs/r1/clusters/distances?max_distance=0").json()["n_groups"] == 0
    j = client.get("/runs/r1/clusters/distances?max_distance=2").json()
    assert j["n_groups"] == 1 and j["groups"][0]["n_clusters"] == 3 and len(j["groups"][0]["pairs"]) == 3
    assert client.get("/runs/r1/clusters/distances").status_code == 422  # max_distance is required


def test_centroid_matches_coherence(tmp_path):
    d = make_run(tmp_path)
    run = R.load_run(d)
    got = R._centroid_of(run, 10)
    want = centroid(run.emb[[0, 1]], np.array([2.0, 1.0]))
    assert np.allclose(got, want)


def test_cluster_detail(client):
    j = client.get("/runs/r1/clusters/10").json()
    assert j["cluster"]["keywords"] == "alpha"
    assert [s["story_id"] for s in j["stories"]] == [0, 1]  # sorted by similarity, descending
    assert j["representatives"] == [{"text": "story 0"}]
    assert client.get("/runs/r1/clusters/999").status_code == 404


def test_noise_log_config_runs(client):
    assert client.get("/runs/r1/noise").json()["total"] == 1
    assert "=== embed ===" in client.get("/runs/r1/log").text
    assert "coherence" in client.get("/config").json()
    assert {r["run_id"] for r in client.get("/runs").json()} == {"r1", "running-run"}


def test_unknown_and_not_done(client):
    assert client.get("/runs/nope/clusters/distances?max_distance=0.1").status_code == 404
    assert client.get("/runs/running-run/clusters/distances?max_distance=0.1").status_code == 409
    assert client.get("/runs/bad id!/noise").status_code == 404
