# GDELT Chokepoint Monitor: Filtering Criteria

Reference document: **which locations and which market types the pipeline filters on**, and how a GDELT GKG record gets tagged.

> **Status:** Implemented, first version. Theme codes were validated on 2026-11-15 (see `reports/theme_validation.md`). Big-city exclusions and broad-theme narrowing were applied after the test day (`reports/test_day_2026-11-14.md`). Not yet hand-labelled for precision. The machine-readable source of truth is `config/zones.yaml` and `config/markets.yaml`. If this doc and the YAML disagree, the YAML wins. Update this doc when you change the YAML.

---

## 1. How a record is classified (summary)

Each GKG record goes through this flow:

1. **Prefilter (cheap):** keep the row only if its raw text contains at least one of:
   - a zone name or alias (section 2.3)
   - a location in country `IR, MU, AE, TC, SA, QA, KU, BA, IZ, YM, DJ, ER, SO, EG, SU, IN, PK, JO, IS` (JO and IS were added for Aqaba and Eilat)

   Market keywords are *not* part of this gate. A keyword alone can never produce a zone match, so checking it here would only cost time.
2. **Zone match:** a known GDELT FeatureID, OR a name/alias in a location fullname, OR coordinates (location types 3 and 4 only), OR a name in the page title. Why a row got its zone is stored in `zone_evidence`.
3. **Market match:** themes OR orgs OR title/URL keywords, per bucket.
4. **Store:** one row per **record × zone × market_bucket**.
   - Zone match but no market/risk match → bucket `other` (stored, **never alerts**).
   - A record can be in several zones and several buckets.

Every stored row carries **both** a `zone` / `zone_group` and a `market_bucket`, so you can filter on either.

---

## 1b. Relevance filter (per-project pipeline)

In the per-project pipeline an article must also pass stages 2-4, in order; the first failing stage drops it (code: `src/pipeline/filters/`, defaults in `filters/config.ts`).

1. **location**: steps 1-2 above (zone match). No switch.
2. **weak-location**: if the only zone evidence is country-level (a zone name that is just a country, e.g. "Iran", "UAE"), require a GDELT city/landmark point inside the zone, a listed FeatureID, or a specific place name from the zone's name list.
3. **roundup**: drop titles containing news in brief, morning briefing, evening briefing, live updates, live:, what to know, top stories, headlines, daily digest, week in review.
4. **topic**: must match at least one signal bucket (themes, orgs or keywords).

Stages 2-4 are on by default; a project overrides them under `filters` in its markets config (`weak_location`, `roundup`, `topic`, each with `enabled`; `roundup.phrases` replaces the blocklist; `weak_location.extra_country_names` adds names to the country list). Each processed file logs `kept N, dropped: location X, weak-location Y, roundup Z, topic W`.

---

## 2. Locations (zones)

### 2.1 Circle zones (haversine distance ≤ radius)

| zone_id | Group | Center (lat, lon) | Radius (km) | What it covers |
|---|---|---|---|---|
| hormuz_core | hormuz | 26.55, 56.30 | 150 | Strait of Hormuz |
| fujairah_khorfakkan | hormuz | 25.15, 56.35 | 75 | Fujairah / Khor Fakkan bunkering & storage hub |
| gulf_of_oman | hormuz | 24.60, 58.40 | 350 | Gulf of Oman approaches |
| pg_ras_tanura | persian_gulf | 26.64, 50.16 | 75 | Saudi crude export terminal |
| pg_ras_laffan | persian_gulf | 25.92, 51.53 | 75 | Qatar LNG hub |
| pg_kharg | persian_gulf | 29.23, 50.32 | 75 | Iran's main crude terminal |
| pg_jebel_ali | persian_gulf | 25.01, 55.06 | 75 | Dubai container port |
| pg_basra_umm_qasr | persian_gulf | 30.04, 47.93 | 75 | Iraqi oil & grain ports |
| pg_jubail | persian_gulf | 27.00, 49.66 | 75 | Saudi petrochem / fertilizer (SABIC, Ma'aden) |
| bab_el_mandeb | red_sea_bab | 12.65, 43.40 | 150 | Bab el-Mandeb strait |
| hodeidah_rasisa | red_sea_bab | 14.80, 42.95 | 100 | Houthi-held ports (Hodeidah, Ras Isa) |
| gulf_of_aden | red_sea_bab | 12.20, 48.00 | 400 | Gulf of Aden |
| suez_portsaid | red_sea_bab | 31.26, 32.30 | 75 | Suez Canal north end / Port Said |
| as_duqm | arabian_sea | 19.67, 57.70 | 75 | Oman: Duqm port/refinery |
| as_salalah | arabian_sea | 16.95, 54.00 | 75 | Oman: Salalah container port |
| as_karachi | arabian_sea | 24.85, 66.98 | 50 | Pakistan: Karachi |
| as_mundra | arabian_sea | 22.74, 69.70 | 50 | India: Mundra port |
| as_jamnagar | arabian_sea | 22.47, 70.06 | 50 | India: Jamnagar refinery complex |
| as_mumbai | arabian_sea | 18.95, 72.84 | 40 | India: Mumbai / JNPT |

### 2.2 Shape zones (coordinates in lon, lat order)

| zone_id | Group | Shape | Condition |
|---|---|---|---|
| red_sea | red_sea_bab | Points within **150 km** of the line `(32.55 29.95) → (38.10 24.10) → (39.20 21.50) → (37.20 19.60) → (42.95 14.80)` | Always counts (but see name-collision rule) |
| arabian_sea_lane | arabian_sea | Polygon `(50 8, 72 8, 72 25, 50 25)` | **Counts only if a market or risk rule also matches.** Stops cyclone and Indian/Pakistani coastal news from flooding the feed. |

### 2.3 Name matching

GDELT geocodes water bodies inconsistently, so we also match on names (case-insensitive) in the **location fullname** and the **page title**:

| Name(s) | Zone |
|---|---|
| Strait of Hormuz, Hormuz, Musandam, Khasab, Qeshm, Bandar Abbas, Abu Musa, Tunb | hormuz_core |
| Fujairah | fujairah_khorfakkan |
| Gulf of Oman, Jask, Chabahar | gulf_of_oman |
| Persian Gulf, Arabian Gulf | pg_general (name-only zone with no coordinates, in group `persian_gulf`) |
| Kharg | pg_kharg |
| Ras Tanura | pg_ras_tanura |
| Ras Laffan | pg_ras_laffan |
| Bab el-Mandeb, Bab al-Mandab | bab_el_mandeb |
| Hodeidah, Ras Isa | hodeidah_rasisa |
| Red Sea | red_sea |
| Gulf of Aden | gulf_of_aden |
| Suez Canal | suez_portsaid |
| Arabian Sea | arabian_sea_lane (counts only with a market or risk match) |

The exact name→zone map, including spelling aliases (Hudaydah, Al Fujayrah, Khor Fakkan, Bab al Mandab, Ras Tannurah, Khark…), lives in `config/zones.yaml`.

GDELT FeatureIDs found on 2026-11-14 are hard-coded there (`feature_ids`). A location carrying one of these IDs matches its zone whatever its coordinates. This matters because GDELT geocodes "Qeshm" to Kurdistan. "Strait of Hormuz", Kharg, Ras Tanura and Ras Laffan were never geocoded that day, so they are caught by the title rule only. Full table: `reports/test_day_2026-11-14.md`.

### 2.4 Location rules and exceptions

- **Big cities are ignored for coordinate matches** (added 2026-11-15 after the test day): Cairo, Giza, Zamalek, Mecca, Sana'a, Dubai, Sharjah, Ajman, Doha, Lusail, Al Rayyan, Mumbai/Bombay, plus everything GDELT places in the **Cairo (EG11) and Giza (EG08) governorates**. These sat inside zone circles/buffers and brought in mostly general city news. Such an article still counts if its **title** names a zone, or through a FeatureID or zone-name rule. Lists: `coord_exclude_places` and `coord_exclude_adm1` in `zones.yaml`.
- **Only GDELT location types 3 (US City) and 4 (World City/landmark) are used for coordinate matches.**
  Types 1 (Country) and 5 (ADM1/region) are centroids and are ignored for coordinates. For example, Yemen's centroid would pull in the whole civil war, and Oman/UAE centroids sit near the Gulf of Oman.
- **Name-collision rule ("Red Sea"):** a match on **Red Sea Governorate, Egypt** (Hurghada, Sharm el-Sheikh) or **Red Sea State, Sudan** counts **only if a market or maritime rule also matches**. This filters out tourism and Sudan-conflict news. It is detected by ADM1 code (`EG26`, `SU36`), by place names in the location (Hurghada, Sharm el-Sheikh, Marsa Alam, El Gouna, Safaga, Port Sudan, Suakin), or by those names in the title.
- **"Conditional" means:** the record must land in at least one real bucket (risk or a market), not just `other`.
- **arabian_sea_lane** needs a market/risk match (see 2.2). This applies to both coordinate and "Arabian Sea" name matches.
- **pg_general** has no coordinates. Only the names "Persian Gulf" / "Arabian Gulf" trigger it.

### 2.5 Zone groups (for reporting and alerts)

| zone_group | Zones |
|---|---|
| `hormuz` | hormuz_core, fujairah_khorfakkan, gulf_of_oman |
| `persian_gulf` | pg_general, pg_ras_tanura, pg_ras_laffan, pg_kharg, pg_jebel_ali, pg_basra_umm_qasr, pg_jubail |
| `red_sea_bab` | red_sea, bab_el_mandeb, hodeidah_rasisa, gulf_of_aden, suez_portsaid |
| `arabian_sea` | as_duqm, as_salalah, as_karachi, as_mundra, as_jamnagar, as_mumbai, arabian_sea_lane |

"Core zones" (precision target ≥ 0.8) = `hormuz` + `persian_gulf`.

---

## 3. Market buckets

A record gets a bucket if it matches **at least 1 theme OR 1 org OR 1 title/URL keyword** for that bucket. What matched is stored in `matched_themes`, `matched_orgs` and `matched_keywords`.

`*` = prefix/contains match.

> Theme lists below are the **validated** ones, already corrected from the original spec. What was renamed or dropped and why: `reports/theme_validation.md`. Broad codes (generic CRISISLEX, WB_507, WB_435, WB_1949, WB_337) were narrowed on 2026-11-15; see below.

### 3.1 `risk` (cross-cutting, applies to all markets)

| Type | Values |
|---|---|
| Themes | `MARITIME`, `MARITIME_INCIDENT`, `MARITIME_PIRACY`, `BLOCKADE`, `ARMEDCONFLICT`, `MILITARY`, `TERROR`, `KILL`, `WOUND`, `SEIZE`, `CEASEFIRE`, `SANCTIONS`, `CRISISLEX_T03_DEAD`, `CRISISLEX_T02_INJURED`, `CRISISLEX_T04_INFRASTRUCTURE`. Generic CRISISLEX codes (safety, health…) were removed: they tagged ~1/3 of records with no real risk signal. |
| Orgs | IRGC / Revolutionary Guard, Houthi / Ansar Allah, UKMTO, JMIC, CENTCOM, US Navy, Fifth Fleet |
| Keywords | seize, seized, seizure, mine, drone, missile, projectile, attack, blockade, closure, escort, transit, "Project Freedom", tanker hit, boarded |

### 3.2 `crude_refined`: Brent, tanker freight, diesel / jet fuel

| Type | Values |
|---|---|
| Themes | `ENV_OIL`, `ECON_OILPRICE`, `FUELPRICES`, `WB_507_ENERGY_AND_EXTRACTIVES` (**only with a keyword hit**), `ECON_DIESELPRICE`, `ECON_GASOLINEPRICE`, `ECON_HEATINGOILPRICE`, `WB_*OIL*` (excluding `*SOIL*`). `ECON_ENERGY` does not exist and was replaced. |
| Orgs | OPEC, IEA, Saudi Aramco, NIOC, ADNOC, KPC, SOMO, Kpler, Vortexa |
| Keywords | Brent, WTI, crude, barrel, bpd, tanker, VLCC, Suezmax, Aframax, refinery, diesel, gasoil, jet fuel, naphtha, fuel oil, bunker, East-West pipeline, Habshan, Yanbu, SPR |

### 3.3 `lng_gas`: Qatar LNG (~1/5 of global supply, no bypass), Asian & European gas prices

| Type | Values |
|---|---|
| Themes | `ENV_NATURALGAS`, `ECON_NATGASPRICE`; `WB_507_ENERGY_AND_EXTRACTIVES` **only together with a keyword hit** |
| Orgs | QatarEnergy, Qatar Petroleum, ADNOC Gas, Oman LNG, Shell, TotalEnergies, JERA, KOGAS |
| Keywords | LNG, liquefied natural gas, natural gas, gas price, TTF, JKM, Ras Laffan, North Field, LNG carrier, regasification |

### 3.4 `fertilizer_agri`: ~1/3 of seaborne fertilizer trade crosses Hormuz

Themes are weak for this market, so it relies mainly on keywords and orgs.

| Type | Values |
|---|---|
| Themes | `FOOD_SECURITY`, `WB_199_FOOD_SECURITY`, `WB_*AGRICULTURE*` (but `WB_435_AGRICULTURE_AND_FOOD_SECURITY` and `WB_1949_CLIMATE_SMART_AGRICULTURE` **only with a keyword hit**), `WB_*FERTILIZERS*`, `TAX_FOODSTAPLES_GRAIN*` / `_WHEAT` / `_CORN` / `_MAIZE` / `_CEREALS` / `_SOYBEAN` / `_BARLEY` / `_RICE`. `ECON_*FOOD*` and `ENV_*FERTILIZ*` don't exist and were replaced. |
| Orgs | SABIC, SABIC Agri-Nutrients, Ma'aden, QAFCO, Fertiglobe, Yara, Nutrien, CF Industries, FAO, WFP, IFA |
| Keywords | fertilizer, fertiliser, urea, ammonia, DAP, MAP, phosphate, potash, sulphur, sulfur, granular urea, grain, wheat, food prices, crop costs (plus plural forms; see YAML) |

### 3.5 `shipping_insurance`: tanker/container rates, war-risk premiums, Suez revenue

| Type | Values |
|---|---|
| Themes | `MARITIME`, `WB_1799_MARINE_TRANSPORT`, `WB_1941_WATERBORNE_TRANSPORT`, `WB_794_FREIGHT_SERVICES`, `WB_793_TRANSPORT_AND_LOGISTICS_SERVICES`, `WB_1173_TRANSPORT_LOGISTICS_PROVIDERS`, `WB_337_INSURANCE` (**only with a keyword hit**). `TRANSPORT*` doesn't exist; `ECON_TRADE*` (trade disputes only) was dropped; `WB_*TRANSPORT*` was narrowed to marine/freight. |
| Orgs | Maersk, MSC, CMA CGM, Hapag-Lloyd, COSCO, Evergreen, ONE, Frontline, Euronav, Bahri, Lloyd's, Lloyd's List, Lloyd's Market Association, Joint War Committee, BIMCO, Intertanko, Clarksons, Xeneta, Drewry, Baltic Exchange, Suez Canal Authority |
| Keywords | freight, freight rate, charter rate, war risk, war-risk premium, insurance, reinsurance, P&I, Joint War Committee, listed area, rerouting, Cape of Good Hope, Suez Canal revenue, container rates, transit, AIS, dark fleet, shadow fleet, ship-to-ship |

### 3.6 `other`

Zone match, but no market or risk match. Stored for completeness. **Never alerts.**

---

## 4. Keyword matching rules

- Case-insensitive regex with **word boundaries**.
- Runs on `PAGE_TITLE` (from the Extras field) **plus the URL slug**, with `-` and `_` replaced by spaces.
- **Ambiguous short tokens** must be **uppercase-exact** in the title, or appear together with a context word (e.g. DAP/MAP with "fertilizer", AIS with "vessel"): `MAP`, `DAP`, `ONE`, `MSC`, `SPR`, `AIS`. Context words are listed in the YAML. The uppercase rule is ignored for ALL-CAPS headlines.
- **Org matching:** case-insensitive with word boundaries; orgs of 4 characters or fewer (OPEC, IEA, KPC, FAO, MSC…) must equal the GDELT org name exactly.
- Theme matching uses `V2Themes`. Org matching uses `V2Organizations`.

---

## 5. Source coverage

- **English only.** Only the English feed (`lastupdate.txt`) is ingested. The translated feed (`lastupdate-translation.txt`) is off (`FEEDS` in `ingest.py`).
- Records with a non-empty `TranslationInfo` are rejected, and so are titles where fewer than half the letters are Latin (the English feed sometimes carries other scripts). Trade-off: Persian and Arabic outlets often report first, so some stories show up later.
- Rows already stored with `translated = true` are hidden by the `events` view.

---

## 6. Alerting criteria (what triggers an alert)

- Unit: `count(distinct dedup_key)` per day, per (zone_group, market_bucket). `dedup_key` collapses wire reprints of the same headline.
- **Alert when z-score ≥ 3 AND count ≥ 5**, vs. a 28-day rolling mean/stddev.
- **No alerts on tone**: conflict coverage is permanently negative.
- Bucket `other` never alerts.
- Each (date, zone_group, bucket) alerts at most once.
- Health alert: no file ingested for 2 hours.

---

## 7. Known noise sources (why the rules above exist)

| Noise | Mitigation |
|---|---|
| Country/region centroids (Yemen, Oman, UAE) matching everything | Coordinates only from location types 3 and 4 |
| Big cities inside zones (Cairo, Mecca, Sana'a, Dubai, Doha, Mumbai) | `coord_exclude_places` / `coord_exclude_adm1` |
| Generic GDELT tags (CRISISLEX safety/health, energy, agriculture, insurance) | Removed, or count only with a keyword |
| Yemen civil war / Sudan conflict news | Type 3/4 rule + Red Sea name-collision rule |
| Egyptian Red Sea tourism (Hurghada, Sharm) | Red Sea name-collision rule |
| Cyclones, Indian/Pakistani coastal news | arabian_sea_lane needs a market/risk match |
| Wire reprints inflating counts | `dedup_key` (sha1 of normalized title) |
| "MAP", "ONE", "AIS"… as ordinary words | Uppercase-exact / context-word rule |

---

## 8. Change log

| Date | Change | By |
|---|---|---|
| 2026-11-15 | Initial criteria from spec (pre-validation) | |
| 2026-11-15 | Name→zone map finalized: Chabahar → gulf_of_oman; Persian/Arabian Gulf → new `pg_general` zone; Arabian Sea name needs market/risk match | |
| 2026-11-15 | Implemented. Themes validated and corrected; FeatureIDs from 2026-11-14 added; spelling aliases added; JO/IS added to prefilter; market keywords removed from prefilter; `zone_evidence` column added | |
| 2026-11-15 | Noise fixes: big-city coordinate exclusions; generic CRISISLEX removed from risk; WB_507 / WB_435 / WB_1949 / WB_337 need a keyword. Test day: 3,812 → 1,326 records kept | |
