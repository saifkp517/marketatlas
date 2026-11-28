import sys
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import api  # noqa: E402


class FakeModel:
    def encode(self, titles, **kw):
        out = np.zeros((len(titles), 384), dtype=np.float32)
        for i, t in enumerate(titles):
            out[i, len(t) % 384] = 1.0
        return out


def test_embed_shape_and_empty(monkeypatch):
    monkeypatch.setattr(api, "_model", FakeModel())
    c = TestClient(api.app)
    r = c.post("/embed", json={"titles": ["a", "bb"]})
    assert r.status_code == 200
    v = r.json()["vectors"]
    assert len(v) == 2 and len(v[0]) == 384
    assert c.post("/embed", json={"titles": []}).json() == {"vectors": []}


def test_only_embed_route():
    paths = {r.path for r in api.app.routes if getattr(r, "methods", None)}
    assert "/embed" in paths
    assert not paths & {"/runs", "/health"}
