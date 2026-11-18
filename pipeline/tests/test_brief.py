import math
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import brief as B  # noqa: E402
from store import Store  # noqa: E402

CFG = {"model": "claude-haiku-5-5", "stories": 3, "headlines_per_story": 2, "max_tokens": 1000,
       "momentum_surging": 2.0, "momentum_fading_fast": 0.5}
END = datetime(2026, 11, 15, 9, 0, tzinfo=timezone.utc)


def cluster(rank, velocity=0.0, n_reps=3):
    return {"rank": rank, "cluster_id": 100 + rank, "keywords": f"kw{rank}", "size": 10 * rank,
            "n_stories": 5 * rank, "n_sources": rank + 1, "velocity": velocity,
            "representatives": [{"id": str(i), "text": f"Headline {rank}.{i}", "sources": ["a", "b", "c", "d"],
                                 "dup_count": 1, "similarity": 0.9} for i in range(n_reps)]}


class FakeClient:
    """Stands in for anthropic.Anthropic: tests never call the real API."""
    def __init__(self, outcomes):
        self.outcomes, self.calls = list(outcomes), []
        self.messages = SimpleNamespace(parse=self._parse)

    def _parse(self, **kw):
        self.calls.append(kw)
        o = self.outcomes.pop(0)
        if isinstance(o, Exception):
            raise o
        return SimpleNamespace(parsed_output=o, stop_reason="end_turn")


def slots(n=1):
    return B.Slots(title=f"T{n}", what="W", where="Here", bottom_line="Fact.")


def test_trend_labels():
    t = lambda v: B.trend(v, CFG)  # noqa: E731
    assert t(0.0)["label"] == "Steady"
    assert t(math.log(2.5))["label"] == "Escalating" and "2.5" in t(math.log(2.5))["text"]
    assert t(math.log(1.4))["label"] == "Rising"
    assert t(math.log(0.8))["label"] == "Fading"
    assert t(math.log(0.4))["label"] == "Fading fast"


def test_skeleton_top3_only_and_numbers_from_code():
    sk = B.build_skeleton([cluster(i) for i in range(1, 5)], CFG)
    assert [s["rank"] for s in sk] == [1, 2, 3]
    s = sk[1]
    assert s["coverage"] == {"headlines": 20, "stories": 10, "outlets": 3}
    assert len(s["headlines"]) == 2 and s["headlines"][0]["outlets"] == ["a", "b", "c"]  # shown: 2 headlines, 3 outlets
    assert len(s["model_input"]) == 3                                                    # model sees every representative


def test_ok_brief_is_stored_and_latest(tmp_path):
    st = Store(tmp_path)
    fc = FakeClient([slots(1), slots(2), slots(3)])
    b = B.generate_brief(st, "r1", END, [cluster(i) for i in range(1, 5)], CFG, client=fc)
    assert b["status"] == "ok" and len(fc.calls) == 3 and b["stories"][2]["slots"]["title"] == "T3"
    assert "model_input" not in b["stories"][0]
    assert st.read_input if False else st.read_brief_input("r1")["stories"][0]["model_input"]
    assert st.latest_brief()["run_id"] == "r1"
    sent = fc.calls[0]["messages"][0]["content"]
    assert "Headline 1.0" in sent and "Headline 2.0" not in sent  # a story's call only carries its own headlines
    assert fc.calls[0]["model"] == "claude-haiku-5-5"


def test_retry_once_then_ok(tmp_path):
    fc = FakeClient([ValueError("bad json"), slots(1)])
    b = B.generate_brief(Store(tmp_path), "r1", END, [cluster(1)], CFG, client=fc)
    assert b["status"] == "ok" and len(fc.calls) == 2


def test_invalid_twice_stores_failed_brief(tmp_path):
    st = Store(tmp_path)
    fc = FakeClient([ValueError("bad"), ValueError("bad again"), slots(2)])
    b = B.generate_brief(st, "r1", END, [cluster(1), cluster(2)], CFG, client=fc)
    assert b["status"] == "failed" and "story #1" in b["error"]
    assert b["stories"][0]["slots"] is None and b["stories"][1]["slots"] is not None
    assert st.read_brief("r1")["status"] == "failed"
    assert st.latest_brief() is None  # failed briefs are never "latest"


def test_regenerate_from_saved_input(tmp_path):
    st = Store(tmp_path)
    B.generate_brief(st, "r1", END, [cluster(1)], CFG, client=FakeClient([ValueError("x"), ValueError("x")]))
    assert st.read_brief("r1")["status"] == "failed"
    b = B.regenerate_brief(st, "r1", CFG, client=FakeClient([slots(1)]))
    assert b["status"] == "ok" and st.latest_brief()["run_id"] == "r1"
    assert B.regenerate_brief(st, "nope", CFG, client=FakeClient([])) is None


def test_missing_credentials_is_a_failed_brief_not_a_crash(tmp_path, monkeypatch):
    def boom():
        raise RuntimeError("no credentials")
    monkeypatch.setattr(B, "make_client", boom)
    b = B.generate_brief(Store(tmp_path), "r1", END, [cluster(1)], CFG)
    assert b["status"] == "failed" and "no credentials" in b["error"]


def test_refusal_is_a_failure(tmp_path):
    class Refusing(FakeClient):
        def _parse(self, **kw):
            return SimpleNamespace(parsed_output=None, stop_reason="refusal")
    b = B.generate_brief(Store(tmp_path), "r1", END, [cluster(1)], CFG, client=Refusing([]))
    assert b["status"] == "failed"
