"""Unit tests for classify.py on hand-written GKG 2.1 rows."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import classify as C  # noqa: E402


@pytest.fixture(scope="module")
def rules():
    return C.load_rules()


def gkg_row(rid="20260413120000-1", date="20260413120000", source="example.com",
            url="https://example.com/news/story", themes="", locations="", orgs="",
            tone="-3.5,1,4.5,5.5,20,0,300", amounts="", translation="", title=""):
    cols = [""] * 27
    cols[0], cols[1], cols[2], cols[3], cols[4] = rid, date, "1", source, url
    cols[8], cols[10], cols[14], cols[15] = themes, locations, orgs, tone
    cols[24], cols[25] = amounts, translation
    cols[26] = f"<PAGE_TITLE>{title}</PAGE_TITLE>" if title else ""
    return "\t".join(cols)


def loc(typ, name, cc, adm1, lat, lon, fid="-1", off=10):
    return f"{typ}#{name}#{cc}#{adm1}##{lat}#{lon}#{fid}#{off}"


BANDAR_ABBAS = loc(4, "Bandar Abbas, Hormozgan, Iran", "IR", "IR11", 27.1832, 56.2666, "-3055205")
IRAN_COUNTRY = loc(1, "Iran", "IR", "IR", 32, 53, "IR")
YEMEN_COUNTRY = loc(1, "Yemen", "YM", "YM", 15.5, 47.5, "YM")
MARIB = loc(4, "Marib, Marib, Yemen", "YM", "YM14", 15.4629, 45.3253, "-1")
HURGHADA = loc(4, "Hurghada, Al Bahr al Ahmar, Egypt", "EG", "EG26", 27.2574, 33.8129, "-290994")
MUMBAI = loc(4, "Nhava Sheva, Maharashtra, India", "IN", "IN16", 18.95, 72.95, "-1")
ARABIAN_SEA_PT = loc(4, "Some Island, India", "IN", "IN00", 15.0, 65.0, "-1")


# ------------------------------------------------------------------ parsing
def test_parse_line_fields():
    line = gkg_row(themes="MARITIME,10;ENV_OIL,20;MARITIME,50", orgs="opec,5;opec,9",
                   locations=BANDAR_ABBAS, title="Oil &amp; tankers", translation="srclc:fas;eng:GT-FAS 1.0")
    r = C.parse_line(line)
    assert r["gkg_record_id"] == "20260413120000-1"
    assert r["ts"].year == 2026 and r["ts"].hour == 12
    assert r["themes"] == {"MARITIME", "ENV_OIL"}
    assert r["orgs"] == ["opec"]
    assert r["tone"] == -3.5
    assert r["translated"] is True
    assert r["title"] == "Oil & tankers"
    assert r["locations"][0]["type"] == 4 and r["locations"][0]["feature_id"] == "-3055205"


def test_parse_line_short_row_is_none():
    assert C.parse_line("a\tb\tc") is None


def test_url_slug():
    assert C.url_slug("https://x.com/world/iran-seizes_tanker.html?x=1") == "world iran seizes tanker"


def test_dedup_key_collapses_reprints():
    a = C.dedup_key("Iran seizes two container ships near Hormuz - Reuters")
    b = C.dedup_key("Iran Seizes Two Container Ships Near Hormuz | The National")
    c = C.dedup_key("Iran seizes two container ships near Hormuz!")
    assert a == b == c
    assert C.dedup_key("", "https://a/b") != C.dedup_key("", "https://a/c")


# ----------------------------------------------------------------------- geo
def test_haversine_known_distance():
    # Dubai -> Abu Dhabi ~ 125 km
    assert 115 < C.haversine_km(25.2048, 55.2708, 24.4539, 54.3773) < 135


def test_point_to_polyline():
    line = [[32.55, 29.95], [38.10, 24.10]]
    assert C.point_to_polyline_km(29.95, 32.55, line) < 0.01
    assert C.point_to_polyline_km(29.95, 34.0, line) > 50


# ------------------------------------------------------------------- zones
def test_coordinate_match_city(rules):
    rec = C.parse_line(gkg_row(locations=BANDAR_ABBAS, title="Port news"))
    z = C.match_zones(rec, rules)
    assert "hormuz_core" in z and z["hormuz_core"] is False


def test_country_centroid_ignored(rules):
    rec = C.parse_line(gkg_row(locations=";".join([IRAN_COUNTRY, YEMEN_COUNTRY]), title="Talks"))
    assert C.match_zones(rec, rules) == {}


def test_inland_city_not_matched(rules):
    rec = C.parse_line(gkg_row(locations=MARIB, title="Marib protest"))
    assert C.match_zones(rec, rules) == {}


def test_title_name_match(rules):
    rec = C.parse_line(gkg_row(locations=IRAN_COUNTRY, title="Shipping through the Strait of Hormuz resumes"))
    z = C.match_zones(rec, rules)
    assert "hormuz_core" in z


def test_name_variants(rules):
    rec = C.parse_line(gkg_row(title="Vessel attacked near Bab al Mandab"))
    assert "bab_el_mandeb" in C.match_zones(rec, rules)


def test_pg_general_name_only(rules):
    rec = C.parse_line(gkg_row(title="Tensions rise in the Persian Gulf"))
    z = C.match_zones(rec, rules)
    assert set(z) == {"pg_general"} and rules.zone_group["pg_general"] == "persian_gulf"


# ---------------------------------------------------------------- buckets
def test_buckets_themes_orgs_keywords(rules):
    rec = C.parse_line(gkg_row(
        themes="ENV_OIL,1;MARITIME,2;WB_1913_SOIL_MANAGEMENT,3",
        orgs="Revolutionary Guard,4;Maersk,9",
        title="Brent jumps as IRGC seizes tanker; war risk premiums climb",
    ))
    b = C.match_buckets(rec, rules)
    assert set(b) >= {"risk", "crude_refined", "shipping_insurance"}
    assert "WB_1913_SOIL_MANAGEMENT" not in b["crude_refined"]["matched_themes"]
    assert "ENV_OIL" in b["crude_refined"]["matched_themes"]
    assert "Brent" in b["crude_refined"]["matched_keywords"]
    assert "Revolutionary Guard" in b["risk"]["matched_orgs"]
    assert "Maersk" in b["shipping_insurance"]["matched_orgs"]
    assert "war risk" in b["shipping_insurance"]["matched_keywords"]


def test_lng_wb507_needs_keyword(rules):
    rec = C.parse_line(gkg_row(themes="WB_507_ENERGY_AND_EXTRACTIVES,1", title="Ministry reshuffle"))
    assert "lng_gas" not in C.match_buckets(rec, rules)
    rec = C.parse_line(gkg_row(themes="WB_507_ENERGY_AND_EXTRACTIVES,1", title="Qatar LNG cargoes delayed"))
    m = C.match_buckets(rec, rules)["lng_gas"]
    assert "WB_507_ENERGY_AND_EXTRACTIVES" in m["matched_themes"] and "LNG" in m["matched_keywords"]


def test_strict_tokens(rules):
    # lowercase 'map' in a normal title: no fertilizer match
    rec = C.parse_line(gkg_row(title="Interactive map of the region"))
    assert "fertilizer_agri" not in C.match_buckets(rec, rules)
    # uppercase DAP in a normal title: match
    rec = C.parse_line(gkg_row(title="India DAP imports slow"))
    assert "DAP" in C.match_buckets(rec, rules)["fertilizer_agri"]["matched_keywords"]
    # all-caps headline: 'ONE' is not treated as the carrier
    rec = C.parse_line(gkg_row(title="IRAN NAMES ONE NEW COMMANDER"))
    assert "shipping_insurance" not in C.match_buckets(rec, rules)
    # lowercase with context word: match
    rec = C.parse_line(gkg_row(url="https://x.com/ais-signals-vessel-dark", title="Ships go dark"))
    assert "AIS" in C.match_buckets(rec, rules)["shipping_insurance"]["matched_keywords"]


def test_keyword_from_url_slug(rules):
    rec = C.parse_line(gkg_row(url="https://x.com/2026/04/urea-prices-surge", title=""))
    assert "urea" in C.match_buckets(rec, rules)["fertilizer_agri"]["matched_keywords"]


# --------------------------------------------------------------- classify
def test_classify_rows_zone_x_bucket(rules):
    line = gkg_row(locations=BANDAR_ABBAS, themes="ENV_OIL,1;MILITARY,2",
                   title="Tanker seized off Bandar Abbas")
    rows = C.classify_line(line, rules)
    pairs = {(r["zone"], r["market_bucket"]) for r in rows}
    assert ("hormuz_core", "risk") in pairs and ("hormuz_core", "crude_refined") in pairs
    assert all(r["zone_group"] in ("hormuz",) for r in rows if r["zone"] == "hormuz_core")
    assert len({r["dedup_key"] for r in rows}) == 1


def test_other_bucket(rules):
    rows = C.classify_line(gkg_row(locations=BANDAR_ABBAS, title="Local football final"), rules)
    assert rows and {r["market_bucket"] for r in rows} == {"other"}


def test_arabian_sea_lane_conditional(rules):
    plain = C.classify_line(gkg_row(locations=ARABIAN_SEA_PT, title="Cyclone weakens"), rules)
    assert plain == []
    mkt = C.classify_line(gkg_row(locations=ARABIAN_SEA_PT, title="Cyclone delays tanker loadings"), rules)
    assert {r["zone"] for r in mkt} == {"arabian_sea_lane"}
    # Arabian Sea by name: also conditional
    assert C.classify_line(gkg_row(title="Arabian Sea fishing season opens"), rules) == []


def test_red_sea_collision(rules):
    tourism = C.classify_line(gkg_row(locations=HURGHADA, title="Hurghada hotels fully booked"), rules)
    assert tourism == []
    maritime = C.classify_line(gkg_row(locations=HURGHADA, themes="MARITIME,1",
                                       title="Ship incident off Hurghada"), rules)
    assert {r["zone"] for r in maritime} == {"red_sea"}


def test_mumbai_circle_unconditional(rules):
    rows = C.classify_line(gkg_row(locations=MUMBAI, title="Monsoon rains"), rules)
    assert {r["zone"] for r in rows} == {"as_mumbai"}  # port point, not the excluded city centre
    assert {r["market_bucket"] for r in rows} == {"other"}


def test_prefilter_drops_unrelated(rules):
    line = gkg_row(locations=loc(4, "Paris, France", "FR", "FR11", 48.85, 2.35), title="Brent crude falls")
    assert C.prefilter(line, rules) is False
    assert C.classify_line(line, rules) == []


# ------------------------------------------------------------ noise fixes
CAIRO = loc(4, "Cairo, Al Qahirah, Egypt", "EG", "EG11", 30.05, 31.25, "-290692")
DUBAI = loc(4, "Dubai, Dubayy, United Arab Emirates", "AE", "AE03", 25.2522, 55.28, "-782831")


def test_big_city_coords_ignored(rules):
    assert C.classify_line(gkg_row(locations=CAIRO, themes="KILL,1", title="Cairo traffic"), rules) == []
    assert C.classify_line(gkg_row(locations=DUBAI, title="Dubai mall opens"), rules) == []


def test_big_city_still_counts_with_zone_in_title(rules):
    rows = C.classify_line(gkg_row(locations=DUBAI, title="Dubai firms reroute cargo away from Strait of Hormuz"), rules)
    assert {r["zone"] for r in rows} == {"hormuz_core"}


def test_generic_crisislex_not_risk(rules):
    rec = C.parse_line(gkg_row(themes="CRISISLEX_CRISISLEXREC,1;CRISISLEX_C07_SAFETY,2", title="Weather update"))
    assert "risk" not in C.match_buckets(rec, rules)
    rec = C.parse_line(gkg_row(themes="CRISISLEX_T03_DEAD,1", title="Update"))
    assert "risk" in C.match_buckets(rec, rules)


def test_broad_themes_need_keyword(rules):
    rec = C.parse_line(gkg_row(themes="WB_507_ENERGY_AND_EXTRACTIVES,1;WB_435_AGRICULTURE_AND_FOOD_SECURITY,2;WB_337_INSURANCE,3",
                               title="Ministry announces budget"))
    assert C.match_buckets(rec, rules) == {}
    rec = C.parse_line(gkg_row(themes="WB_507_ENERGY_AND_EXTRACTIVES,1;WB_337_INSURANCE,3",
                               title="Refinery output and war risk insurance"))
    b = C.match_buckets(rec, rules)
    assert "WB_507_ENERGY_AND_EXTRACTIVES" in b["crude_refined"]["matched_themes"]
    assert "WB_337_INSURANCE" in b["shipping_insurance"]["matched_themes"]


def test_cairo_landmarks_ignored(rules):
    ministry = loc(4, "Wizarat Al Kharijiyah, Al Qahirah, Egypt", "EG", "EG11", 30.06, 31.23, "-1")
    assert C.classify_line(gkg_row(locations=ministry, themes="KILL,1", title="Minister meets envoy"), rules) == []


# ------------------------------------------------------------- English only
HORMUZ_TITLE = "Shipping through the Strait of Hormuz resumes"


def test_english_record_kept(rules):
    assert C.classify_line(gkg_row(locations=IRAN_COUNTRY, title=HORMUZ_TITLE), rules)


def test_translated_record_rejected(rules):
    line = gkg_row(locations=IRAN_COUNTRY, title=HORMUZ_TITLE, translation="srclc:fas;eng:GT-FAS 1.0")
    assert C.classify_line(line, rules) == []


def test_non_latin_title_rejected(rules):
    assert C.classify_line(gkg_row(locations=BANDAR_ABBAS, title="عبور کشتی ها از تنگه هرمز"), rules) == []


def test_is_latin_title():
    assert C.is_latin_title("")
    assert C.is_latin_title("Tehran – تهران talks resume")
    assert C.is_latin_title("Café près de Hormuz")
    assert not C.is_latin_title("Иран закрыл Ормузский пролив")


def test_only_english_feed_enabled():
    import ingest as I
    assert I.FEEDS == ("en",)
    assert all(I.parse_file_url(u)[1] == "en" for u in I.expected_urls(
        I.floor15(I.datetime.now(I.timezone.utc)) - I.timedelta(hours=1), I.datetime.now(I.timezone.utc)))
