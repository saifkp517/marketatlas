"""HTTP clients for the source and sampler APIs. The pipeline imports nothing else from them."""
from __future__ import annotations

import time
from typing import Callable

import httpx


class ServiceError(RuntimeError):
    pass


class _Client:
    name = "service"

    def __init__(self, base_url: str, timeout: float = 60):
        self.base_url = base_url
        self.http = httpx.Client(base_url=base_url, timeout=timeout)

    def _call(self, method: str, path: str, **kw):
        try:
            r = self.http.request(method, path, **kw)
        except httpx.TransportError as e:
            raise ServiceError(f"{self.name} API unreachable at {self.base_url} ({type(e).__name__}). "
                               f"Start it with: pipeline/services.sh start") from e
        if r.status_code >= 400:
            raise ServiceError(f"{self.name} API {method} {path} -> {r.status_code}: {r.text[:300]}")
        return r.json()

    def health(self) -> dict:
        return self._call("GET", "/health")


class SourceClient(_Client):
    name = "source"

    def status(self) -> dict:
        return self._call("GET", "/status")

    def articles(self, start: str, end: str, **filters) -> list[dict]:
        params = {"start": start, "end": end, **{k: v for k, v in filters.items() if v is not None}}
        return self._call("GET", "/articles", params=params)["articles"]


class SamplerClient(_Client):
    name = "sampler"

    def submit(self, run_id: str, headlines: list[dict], force: bool = False, **opts) -> dict:
        body = {"run_id": run_id, "headlines": headlines, "force": force,
                **{k: v for k, v in opts.items() if v is not None}}
        return self._call("POST", "/runs", json=body)

    def run(self, run_id: str) -> dict:
        return self._call("GET", f"/runs/{run_id}")

    def wait(self, run_id: str, timeout: float = 1800, poll: float = 3,
             on_update: Callable[[dict], None] | None = None) -> dict:
        deadline = time.monotonic() + timeout
        last = None
        while True:
            st = self.run(run_id)
            key = (st["status"], st.get("step"))
            if on_update and key != last:
                on_update(st)
                last = key
            if st["status"] == "done":
                return st
            if st["status"] == "failed":
                raise ServiceError(f"sampler run {run_id} failed: {st.get('error')}")
            if time.monotonic() > deadline:
                raise ServiceError(f"sampler run {run_id} still {st['status']} after {timeout:.0f}s")
            time.sleep(poll)

    def clusters(self, run_id: str, limit: int | None = None) -> dict:
        return self._call("GET", f"/runs/{run_id}/clusters", params={"limit": limit} if limit else None)
