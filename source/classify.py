"""Pure parsing + classification for GDELT GKG 2.1 rows.

No I/O except `load_rules()` reading the YAML configs. Everything else takes
strings / dicts and returns plain Python data, so it is easy to unit-test.

Pipeline for one raw TSV line:
    prefilter(line)            -> cheap substring/regex gate
    parse_line(line)           -> dict with the columns we need
    classify(record, rules)    -> list of output rows (record x zone x bucket)
"""
from __future__ import annotations

import fnmatch
import hashlib
import html
import math
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import yaml
from shapely.geometry import Point, Polygon

EARTH_R_KM = 6371.0088
OTHER = "other"

# GKG 2.1 column indexes we use
C_ID, C_DATE, C_SOURCE, C_URL = 0, 1, 3, 4
C_V2THEMES, C_V2LOCATIONS, C_V2ORGS, C_V2TONE = 8, 10, 14, 15
C_AMOUNTS, C_TRANSLATION, C_EXTRAS = 24, 25, 26
N_COLS = 27

_TITLE_RE = re.compile(r"<PAGE_TITLE>(.*?)</PAGE_TITLE>", re.S)


# --------------------------------------------------------------------------- geo
def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_R_KM * math.asin(min(1.0, math.sqrt(a)))


def point_to_polyline_km(lat: float, lon: float, coords_lonlat: list[list[float]]) -> float:
    """Distance from a point to a polyline, in km.

    Uses a local equirectangular projection centred on the point, which is
    accurate to well under 1% at the ~150 km scale we care about.
    """
    kx = math.cos(math.radians(lat)) * math.pi / 180 * EARTH_R_KM
    ky = math.pi / 180 * EARTH_R_KM
    best = float("inf")
    for (lon1, lat1), (lon2, lat2) in zip(coords_lonlat, coords_lonlat[1:]):
        ax, ay = (lon1 - lon) * kx, (lat1 - lat) * ky
        bx, by = (lon2 - lon) * kx, (lat2 - lat) * ky
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        t = 0.0 if seg2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / seg2))
        cx, cy = ax + t * dx, ay + t * dy
        best = min(best, math.hypot(cx, cy))
    return best


def _name_pattern(names: list[str]) -> re.Pattern | None:
    names = [n for n in names if n]
    if not names:
        return None
    parts = []
    for n in sorted(set(names), key=len, reverse=True):
        tokens = re.split(r"[\s\-]+", n.strip())
        parts.append(r"[\s\-]+".join(re.escape(t) for t in tokens))
    return re.compile(r"(?<![\w])(?:" + "|".join(parts) + r")(?![\w])", re.I)


@dataclass
class Zone:
    zone_id: str
    group: str
    circle: tuple[float, float, float] | None = None       # lat, lon, radius_km
    line: tuple[list[list[float]], float] | None = None     # coords lon/lat, radius_km
    polygon: Polygon | None = None
    bbox: tuple[float, float, float, float] | None = None   # min_lat, max_lat, min_lon, max_lon
    name_re: re.Pattern | None = None
    feature_ids: frozenset = frozenset()
    conditional: bool = False
    collision_adm1: frozenset = frozenset()
    collision_loc_re: re.Pattern | None = None
    collision_title_re: re.Pattern | None = None

    def contains(self, lat: float, lon: float) -> bool:
        if self.bbox:
            a, b, c, d = self.bbox
            if not (a <= lat <= b and c <= lon <= d):
                return False
        if self.circle:
            clat, clon, r = self.circle
            return haversine_km(lat, lon, clat, clon) <= r
        if self.line:
            coords, r = self.line
            return point_to_polyline_km(lat, lon, coords) <= r
        if self.polygon is not None:
            return self.polygon.covers(Point(lon, lat))
        return False


def _bbox_for(zone: Zone) -> tuple[float, float, float, float] | None:
    """Generous lat/lon bounding box used as a fast reject before exact tests."""
    if zone.circle:
        lat, lon, r = zone.circle
        dlat = r / 111.0 + 0.1
        dlon = r / (111.0 * max(0.1, math.cos(math.radians(abs(lat) + dlat)))) + 0.1
        return lat - dlat, lat + dlat, lon - dlon, lon + dlon
    if zone.line:
        coords, r = zone.line
        lats = [c[1] for c in coords]
        lons = [c[0] for c in coords]
        dlat = r / 111.0 + 0.1
        dlon = r / (111.0 * math.cos(math.radians(max(map(abs, lats)) + dlat))) + 0.1
        return min(lats) - dlat, max(lats) + dlat, min(lons) - dlon, max(lons) + dlon
    if zone.polygon is not None:
        minx, miny, maxx, maxy = zone.polygon.bounds
        return miny, maxy, minx, maxx
    return None


# ----------------------------------------------------------------------- markets
@dataclass
class Bucket:
    name: str
    themes: list[str]
    themes_exclude: list[str]
    themes_need_keyword: list[str]
    org_exact: frozenset            # short orgs: exact (lowercased) equality
    org_re: re.Pattern | None       # longer orgs: word-boundary search
    org_canon: dict                 # lowercased pattern -> canonical label
    kw_re: re.Pattern | None
    kw_canon: dict
    strict: dict                    # TOKEN -> compiled context regex

    def match_themes(self, themes: set[str], have_kw: bool) -> list[str]:
        out = set()
        for t in themes:
            if (any(fnmatch.fnmatchcase(t, p) for p in self.themes)
                    and not any(fnmatch.fnmatchcase(t, p) for p in self.themes_exclude)):
                out.add(t)
            elif have_kw and any(fnmatch.fnmatchcase(t, p) for p in self.themes_need_keyword):
                out.add(t)
        return sorted(out)

    def match_orgs(self, orgs: list[str]) -> list[str]:
        out = set()
        for o in orgs:
            lo = o.lower()
            if lo in self.org_exact:
                out.add(self.org_canon[lo])
            if self.org_re:
                for m in self.org_re.finditer(o):
                    out.add(self.org_canon.get(_norm_ws(m.group(0)).lower(), m.group(0)))
        return sorted(out)

    def match_keywords(self, title: str, slug: str) -> list[str]:
        text = f"{title} \n {slug}"
        out = set()
        if self.kw_re:
            for m in self.kw_re.finditer(text):
                key = _norm_ws(m.group(0)).lower().replace("-", " ")
                out.add(self.kw_canon.get(key, m.group(0).lower()))
        letters = [c for c in title if c.isalpha()]
        shouting = bool(letters) and sum(c.isupper() for c in letters) / len(letters) > 0.6
        for tok, ctx_re in self.strict.items():
            if not shouting and re.search(rf"(?<![\w]){re.escape(tok)}(?![\w])", title):
                out.add(tok)
            elif ctx_re and re.search(rf"(?<![\w]){re.escape(tok)}(?![\w])", text, re.I) and ctx_re.search(text):
                out.add(tok)
        return sorted(out)


def _norm_ws(s: str) -> str:
    return re.sub(r"[\s\-]+", " ", s).strip()


def _phrase_re(items: list[str]) -> tuple[re.Pattern | None, dict]:
    if not items:
        return None, {}
    canon = {}
    parts = []
    for it in sorted(set(items), key=len, reverse=True):
        canon[_norm_ws(it).lower().replace("-", " ")] = it
        tokens = re.split(r"[\s\-]+", it.strip())
        parts.append(r"[\s\-]+".join(re.escape(t) for t in tokens))
    return re.compile(r"(?<![\w])(?:" + "|".join(parts) + r")(?![\w])", re.I), canon


def _org_rules(orgs: list[str]):
    exact, longer, canon = set(), [], {}
    for o in orgs:
        lo = o.lower()
        canon[_norm_ws(lo)] = o
        canon[lo] = o
        if len(o) <= 4:
            exact.add(lo)
        else:
            longer.append(o)
    rx, c2 = _phrase_re(longer)
    for k, v in c2.items():
        canon.setdefault(k, v)
    return frozenset(exact), rx, canon


# ------------------------------------------------------------------------- rules
@dataclass
class Rules:
    zones: list[Zone]
    zone_group: dict
    buckets: list[Bucket]
    coord_types: frozenset
    prefilter_re: re.Pattern
    coord_exclude: frozenset = frozenset()   # lowercased place names never used for coordinate matches
    coord_exclude_adm1: frozenset = frozenset()  # ADM1 codes never used for coordinate matches
    all_name_re: re.Pattern | None = None
    meta: dict = field(default_factory=dict)


def build_rules(zones_cfg: dict, markets_cfg: dict) -> Rules:
    group_of = {}
    for g, members in zones_cfg["zone_groups"].items():
        for z in members:
            group_of[z] = g

    zones, all_names = [], []
    for zid, z in zones_cfg["zones"].items():
        if zid not in group_of:
            raise ValueError(f"zone {zid} is not in any zone_group")
        zone = Zone(zone_id=zid, group=group_of[zid])
        if "circle" in z:
            c = z["circle"]
            zone.circle = (float(c["lat"]), float(c["lon"]), float(c["radius_km"]))
        if "line_buffer" in z:
            zone.line = (z["line_buffer"]["coords"], float(z["line_buffer"]["radius_km"]))
        if "polygon" in z:
            zone.polygon = Polygon(z["polygon"])
        zone.bbox = _bbox_for(zone)
        names = z.get("names") or []
        all_names += names
        zone.name_re = _name_pattern(names)
        zone.feature_ids = frozenset(str(f) for f in (z.get("feature_ids") or []))
        zone.conditional = bool(z.get("conditional", False))
        col = z.get("collision") or {}
        zone.collision_adm1 = frozenset(col.get("adm1_codes") or [])
        zone.collision_loc_re = _name_pattern(col.get("location_name_contains") or [])
        zone.collision_title_re = _name_pattern(col.get("title_contains") or [])
        zones.append(zone)

    buckets = []
    for name, b in markets_cfg["buckets"].items():
        if name == OTHER:
            raise ValueError("bucket name 'other' is reserved")
        ex, org_re, org_canon = _org_rules(b.get("orgs") or [])
        kw_re, kw_canon = _phrase_re(b.get("keywords") or [])
        strict = {}
        for tok, ctx in (b.get("strict_keywords") or {}).items():
            strict[tok] = _name_pattern(ctx or [])
        buckets.append(Bucket(
            name=name,
            themes=list(b.get("themes") or []),
            themes_exclude=list(b.get("themes_exclude") or []),
            themes_need_keyword=list(b.get("themes_need_keyword") or []),
            org_exact=ex, org_re=org_re, org_canon=org_canon,
            kw_re=kw_re, kw_canon=kw_canon, strict=strict,
        ))

    ccs = zones_cfg.get("prefilter_country_codes") or []
    name_alt = _name_pattern(all_names)
    pf_parts = []
    if ccs:
        pf_parts.append("#(?:" + "|".join(map(re.escape, ccs)) + ")#")
    if name_alt is not None:
        pf_parts.append(name_alt.pattern)
    prefilter_re = re.compile("|".join(pf_parts), re.I)

    return Rules(
        zones=zones, zone_group=group_of, buckets=buckets,
        coord_types=frozenset(int(t) for t in zones_cfg.get("coord_location_types", [3, 4])),
        prefilter_re=prefilter_re, all_name_re=name_alt,
        coord_exclude=frozenset(n.lower() for n in zones_cfg.get("coord_exclude_places") or []),
        coord_exclude_adm1=frozenset(zones_cfg.get("coord_exclude_adm1") or []),
    )


def load_rules(config_dir: str | Path = None) -> Rules:
    config_dir = Path(config_dir or Path(__file__).parent / "config")
    with open(config_dir / "zones.yaml") as f:
        zc = yaml.safe_load(f)
    with open(config_dir / "markets.yaml") as f:
        mc = yaml.safe_load(f)
    return build_rules(zc, mc)


# ----------------------------------------------------------------------- parsing
def prefilter(line: str, rules: Rules) -> bool:
    """Cheap gate on the raw line. A record can only get a zone through a
    location in a listed country or a zone name, so anything else is dropped.
    (Market keywords alone can never produce a zone match, so they are not
    part of the gate.)"""
    return rules.prefilter_re.search(line) is not None


def parse_locations(field_: str) -> list[dict]:
    out = []
    if not field_:
        return out
    for blk in field_.split(";"):
        p = blk.split("#")
        if len(p) < 8:
            continue
        try:
            typ = int(p[0])
        except ValueError:
            continue
        try:
            lat = float(p[5]) if p[5] else None
            lon = float(p[6]) if p[6] else None
        except ValueError:
            lat = lon = None
        out.append({"type": typ, "name": p[1], "cc": p[2], "adm1": p[3],
                    "lat": lat, "lon": lon, "feature_id": p[7]})
    return out


def parse_offset_list(field_: str) -> list[str]:
    """`NAME,offset;NAME,offset` -> unique names, order kept."""
    seen, out = set(), []
    if not field_:
        return out
    for blk in field_.split(";"):
        if not blk:
            continue
        name = blk.rsplit(",", 1)[0]
        if name and name not in seen:
            seen.add(name)
            out.append(name)
    return out


def extract_title(extras: str) -> str:
    if not extras:
        return ""
    m = _TITLE_RE.search(extras)
    return html.unescape(m.group(1)).strip() if m else ""


def url_slug(url: str) -> str:
    """Path part of the URL, with separators turned into spaces."""
    u = re.sub(r"^[a-z]+://[^/]+", "", url or "", flags=re.I)
    u = re.sub(r"[?#].*$", "", u)
    u = re.sub(r"\.(s?html?|php|aspx?|cms)$", "", u, flags=re.I)
    return re.sub(r"[-_/+.%]+", " ", u).strip()


def parse_ts(s: str) -> datetime | None:
    try:
        return datetime.strptime(s, "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        return None


def parse_line(line: str) -> dict | None:
    cols = line.rstrip("\r\n").split("\t")
    if len(cols) < N_COLS:
        return None
    tone = None
    if cols[C_V2TONE]:
        try:
            tone = float(cols[C_V2TONE].split(",", 1)[0])
        except ValueError:
            pass
    return {
        "gkg_record_id": cols[C_ID],
        "ts": parse_ts(cols[C_DATE]),
        "source": cols[C_SOURCE],
        "url": cols[C_URL],
        "themes": set(parse_offset_list(cols[C_V2THEMES])),
        "locations": parse_locations(cols[C_V2LOCATIONS]),
        "orgs": parse_offset_list(cols[C_V2ORGS]),
        "tone": tone,
        "amounts": cols[C_AMOUNTS],
        "translated": bool(cols[C_TRANSLATION].strip()),
        "title": extract_title(cols[C_EXTRAS]),
    }


# ----------------------------------------------------------------------- dedup
_SUFFIX_RE = re.compile(r"\s+(?:[-|–—:]|::)\s+[^-|–—]{2,60}$")


def dedup_key(title: str, url: str = "") -> str:
    t = (title or "").strip()
    if t:
        t = _SUFFIX_RE.sub("", t)  # drop " - Reuters", " | The National"
        t = re.sub(r"[^\w\s]", " ", t.lower())
        t = re.sub(r"\s+", " ", t).strip()
    if not t:
        t = (url or "").lower()
    return hashlib.sha1(t.encode("utf-8")).hexdigest()


# ------------------------------------------------------------------- classify
def match_zones(rec: dict, rules: Rules, evidence: dict | None = None) -> dict[str, bool]:
    """Return {zone_id: is_conditional}. A zone is conditional only if *all*
    of its evidence is conditional (conditional zone, or name-collision).
    If `evidence` is given, it is filled with {zone_id: [why, ...]}."""
    found: dict[str, bool] = {}

    def add(zid: str, cond: bool, why: str):
        found[zid] = found.get(zid, True) and cond
        if evidence is not None:
            lst = evidence.setdefault(zid, [])
            if why not in lst:
                lst.append(why)

    title = rec.get("title") or ""
    for z in rules.zones:
        title_collision = bool(z.collision_title_re and z.collision_title_re.search(title))
        for loc in rec["locations"]:
            loc_collision = bool(
                (z.collision_adm1 and loc["adm1"] in z.collision_adm1)
                or (z.collision_loc_re and z.collision_loc_re.search(loc["name"]))
            )
            how = None
            if z.feature_ids and loc["feature_id"] in z.feature_ids:
                how = "fid"
            elif z.name_re and z.name_re.search(loc["name"]):
                how = "locname"
            elif (loc["type"] in rules.coord_types and loc["lat"] is not None
                  and loc["name"].split(",", 1)[0].strip().lower() not in rules.coord_exclude
                  and loc["adm1"] not in rules.coord_exclude_adm1
                  and loc["lon"] is not None and z.contains(loc["lat"], loc["lon"])):
                how = "coord"
            if how:
                add(z.zone_id, z.conditional or loc_collision or title_collision,
                    f"{how}:{loc['name']}")
        if z.name_re and title and z.name_re.search(title):
            add(z.zone_id, z.conditional or title_collision, "title")
    return found


def match_buckets(rec: dict, rules: Rules) -> dict[str, dict]:
    title = rec.get("title") or ""
    slug = url_slug(rec.get("url", ""))
    out = {}
    for b in rules.buckets:
        kws = b.match_keywords(title, slug)
        th = b.match_themes(rec["themes"], bool(kws))
        orgs = b.match_orgs(rec["orgs"])
        if kws or th or orgs:
            out[b.name] = {"matched_themes": th, "matched_orgs": orgs, "matched_keywords": kws}
    return out


def is_latin_title(title: str, min_share: float = 0.5) -> bool:
    """True if the title is empty or at least `min_share` of its letters are Latin.
    The English feed occasionally carries titles in other scripts."""
    letters = [c for c in title if c.isalpha()]
    if not letters:
        return True
    latin = sum(1 for c in letters if unicodedata.name(c, "").startswith("LATIN"))
    return latin / len(letters) >= min_share


def classify(rec: dict, rules: Rules) -> list[dict]:
    """One output row per (zone, bucket). Empty list = record not kept.
    English only: machine-translated records and non-Latin titles are rejected."""
    if rec["translated"] or not is_latin_title(rec.get("title", "")):
        return []
    ev: dict = {}
    zones = match_zones(rec, rules, ev)
    if not zones:
        return []
    buckets = match_buckets(rec, rules)
    has_market = bool(buckets)
    keep = [z for z, cond in zones.items() if has_market or not cond]
    if not keep:
        return []
    if not buckets:
        buckets = {OTHER: {"matched_themes": [], "matched_orgs": [], "matched_keywords": []}}
    dk = dedup_key(rec.get("title", ""), rec.get("url", ""))
    rows = []
    for z in sorted(keep):
        for bname, m in buckets.items():
            rows.append({
                "gkg_record_id": rec["gkg_record_id"],
                "ts": rec["ts"],
                "source": rec["source"],
                "url": rec["url"],
                "title": rec.get("title", ""),
                "translated": rec["translated"],
                "tone": rec["tone"],
                "zone": z,
                "zone_group": rules.zone_group[z],
                "zone_evidence": " | ".join(ev.get(z, []))[:300],
                "market_bucket": bname,
                "matched_themes": m["matched_themes"],
                "matched_orgs": m["matched_orgs"],
                "matched_keywords": m["matched_keywords"],
                "amounts": rec["amounts"],
                "dedup_key": dk,
            })
    return rows


def classify_line(line: str, rules: Rules) -> list[dict]:
    if not prefilter(line, rules):
        return []
    rec = parse_line(line)
    if rec is None or not rec["gkg_record_id"]:
        return []
    return classify(rec, rules)
