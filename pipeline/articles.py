"""Fetch full article text for the chosen clusters. Free: httpx + trafilatura.

Polite by design: honours robots.txt, one request at a time per site with a
delay between requests, fixed User-Agent, bounded size and time. Every attempt
is returned with a status, so failures (paywall, 404, robots, ...) are recorded
instead of silently dropped.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
from datetime import datetime, timezone
from urllib.parse import urldefrag, urlparse
from urllib.robotparser import RobotFileParser

import httpx
import trafilatura


def url_hash(url: str) -> str:
    return hashlib.sha1(urldefrag(url.strip())[0].encode("utf-8")).hexdigest()


def candidate_ids(cluster: dict, by_id: dict[str, dict]) -> list[str]:
    """Order a cluster's article ids for fetching: representatives first, then the
    other members round-robin across outlets (one per outlet before any outlet twice),
    so a paywalled outlet doesn't eat all the attempts. Ids with no URL, and repeated
    URLs, are dropped."""
    reps = [r["id"] for r in cluster.get("representatives", []) if r.get("id")]
    rep_set = set(reps)
    rest = [i for i in cluster.get("member_ids", []) if i not in rep_set]
    seen_per_source: dict[str, int] = {}
    keyed = []
    for pos, i in enumerate(rest):
        src = (by_id.get(i) or {}).get("source", "")
        k = seen_per_source.get(src, 0)
        seen_per_source[src] = k + 1
        keyed.append((k, pos, i))
    order = reps + [i for _, _, i in sorted(keyed)]
    out, urls = [], set()
    for i in order:
        a = by_id.get(i)
        if not a or not a.get("url"):
            continue
        h = url_hash(a["url"])
        if h not in urls:
            urls.add(h)
            out.append(i)
    return out


class Fetcher:
    def __init__(self, user_agent: str, timeout: float = 10, domain_delay: float = 1.0,
                 min_chars: int = 300, max_bytes: int = 5_000_000):
        self.user_agent = user_agent
        self.delay = domain_delay
        self.min_chars = min_chars
        self.max_bytes = max_bytes
        self.http = httpx.Client(follow_redirects=True, timeout=timeout, headers={
            "User-Agent": user_agent, "Accept": "text/html,application/xhtml+xml"})
        self._guard = threading.Lock()
        self._domain_locks: dict[str, threading.Lock] = {}
        self._last_hit: dict[str, float] = {}
        self._robots: dict[str, RobotFileParser | None] = {}

    # one request at a time per site, with a pause after each
    def _domain_lock(self, host: str) -> threading.Lock:
        with self._guard:
            return self._domain_locks.setdefault(host, threading.Lock())

    def _throttle(self, host: str) -> None:
        wait = self._last_hit.get(host, 0) + self.delay - time.monotonic()
        if wait > 0:
            time.sleep(wait)

    def _allowed(self, url: str, host: str) -> bool:
        if host not in self._robots:
            rp = RobotFileParser()
            try:
                self._throttle(host)
                r = self.http.get(f"{urlparse(url).scheme}://{host}/robots.txt")
                self._last_hit[host] = time.monotonic()
                if r.status_code == 200:
                    rp.parse(r.text.splitlines())
                else:  # no robots.txt (or unreadable): nothing forbids us
                    rp.parse([])
            except httpx.HTTPError:
                rp.parse([])
            self._robots[host] = rp
        return self._robots[host].can_fetch(self.user_agent, url)

    def fetch(self, url: str) -> dict:
        res = {"url": url, "url_hash": url_hash(url), "status": "error", "reason": None, "title": None,
               "text": None, "published": None, "n_chars": 0,
               "fetched_at": datetime.now(timezone.utc).replace(tzinfo=None)}
        host = urlparse(url).netloc.lower()
        if not host or urlparse(url).scheme not in ("http", "https"):
            return {**res, "reason": "bad_url"}
        with self._domain_lock(host):
            try:
                if not self._allowed(url, host):
                    return {**res, "reason": "robots"}
                self._throttle(host)
                try:
                    r = self.http.get(url)
                finally:
                    self._last_hit[host] = time.monotonic()
            except httpx.TimeoutException:
                return {**res, "reason": "timeout"}
            except httpx.HTTPError as e:
                return {**res, "reason": f"net_{type(e).__name__}"}

        code = r.status_code
        if code >= 400:
            reason = ("http_404" if code in (404, 410) else "blocked" if code in (401, 402, 403, 451)
                      else "rate_limited" if code == 429 else f"http_{code}")
            return {**res, "reason": reason}
        if "html" not in r.headers.get("content-type", "") and "xml" not in r.headers.get("content-type", ""):
            return {**res, "reason": "not_html"}
        if len(r.content) > self.max_bytes:
            return {**res, "reason": "too_large"}

        try:
            raw = trafilatura.extract(r.text, url=str(r.url), output_format="json", with_metadata=True,
                                      include_comments=False, include_tables=False)
        except Exception as e:  # extraction must never crash a run
            return {**res, "reason": f"extract_{type(e).__name__}"}
        if not raw:
            return {**res, "reason": "no_text"}
        doc = json.loads(raw)
        text = (doc.get("text") or "").strip()
        res.update(title=doc.get("title"), published=doc.get("date"), text=text, n_chars=len(text))
        if len(text) < self.min_chars:
            return {**res, "reason": "too_short"}
        return {**res, "status": "ok"}
