import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from articles import candidate_ids, url_hash  # noqa: E402
from store import Store  # noqa: E402


def art(i, source, url=None):
    return {"gkg_record_id": i, "source": source, "url": url if url is not None else f"https://{source}/{i}"}


def test_url_hash_ignores_fragment():
    assert url_hash("https://a.com/x#top") == url_hash("https://a.com/x")
    assert url_hash("https://a.com/x") != url_hash("https://a.com/y")


def test_candidate_order_reps_first_then_round_robin_by_source():
    by_id = {i: art(i, s) for i, s in [("1", "a"), ("2", "a"), ("3", "a"), ("4", "b"), ("5", "c"), ("6", "b")]}
    cluster = {"representatives": [{"id": "3"}], "member_ids": ["1", "2", "3", "4", "5", "6"]}
    # rep 3 first; then first article of each outlet (1, 4, 5), then second ones (2, 6)
    assert candidate_ids(cluster, by_id) == ["3", "1", "4", "5", "2", "6"]


def test_candidate_skips_missing_url_and_duplicate_urls():
    by_id = {"1": art("1", "a"), "2": art("2", "a", url=""), "3": art("3", "b", url="https://a/1#frag"),
             "4": art("4", "b", url="https://b/other")}
    cluster = {"representatives": [], "member_ids": ["1", "2", "3", "4"]}
    # 2 has no URL; 3 is the same page as 1 apart from the #fragment
    assert candidate_ids(cluster, by_id) == ["1", "4"]


def test_store_roundtrip_and_cache(tmp_path):
    st = Store(tmp_path)
    now = datetime(2026, 11, 14, tzinfo=timezone.utc)
    row = {"run_id": "r1", "cluster_id": 1, "url_hash": "h1", "url": "https://a/1", "gkg_record_id": "1",
           "source": "a", "headline": "H", "headline_ts": now, "status": "ok", "reason": None, "title": "T",
           "text": "body", "published": None, "n_chars": 4, "fetched_at": datetime(2026, 11, 14), "reused": False}
    st.write_articles("r1", "2026-11-14", [row, {**row, "url_hash": "h2", "status": "failed", "reason": "blocked"}])
    st.write_articles("r1", "2026-11-14", [row])  # same run_id overwrites, never duplicates
    assert set(st.cached_ok(["h1", "h2"], exclude_run="other")) == {"h1"}
    assert st.cached_ok(["h1"], exclude_run="r1") == {}
