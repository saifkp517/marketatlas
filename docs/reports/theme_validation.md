# Theme validation report

Every theme code from the spec was checked against two sources:

1. `LOOKUP-GKGTHEMES.TXT` (59,315 codes, downloaded 2026-11-15)
2. Real theme frequencies in one full day of GKG: 2026-11-14, both feeds, 192 files, ~208k articles (`reports/theme_freq_2026-11-14.json`)

"Docs/day" is the number of articles that day, across **all** of GDELT, carrying a matching code.

## Kept as specified (exist and occur in data)

| Bucket | Code | Docs/day |
|---|---|---|
| risk | MARITIME | 11,778 |
| risk | MARITIME_INCIDENT | 6,456 |
| risk | MARITIME_PIRACY | 961 |
| risk | BLOCKADE | 1,025 |
| risk | ARMEDCONFLICT | 23,713 |
| risk | MILITARY | 8,727 |
| risk | TERROR | 6,878 |
| risk | KILL | 22,534 |
| risk | WOUND | 9,370 |
| risk | SEIZE *(was "verify": exists)* | 2,604 |
| risk | CEASEFIRE *(was "verify": exists)* | 1,794 |
| risk | SANCTIONS *(was "verify": exists)* | 1,983 |
| risk | CRISISLEX_* (21 codes) | 246,677 code-hits |
| crude_refined | ENV_OIL | 5,482 |
| crude_refined | ECON_OILPRICE | 946 |
| crude_refined | FUELPRICES | 1,391 |
| crude_refined | WB_507_ENERGY_AND_EXTRACTIVES | 15,822 |
| crude_refined | WB_\*OIL\* (15 codes, after excluding SOIL) | 4,060 |
| lng_gas | ENV_NATURALGAS | 929 |
| lng_gas | WB_507_ENERGY_AND_EXTRACTIVES (only with a keyword hit) | 15,822 |
| fertilizer_agri | FOOD_SECURITY *(was "verify": exists)* | 1,386 |
| fertilizer_agri | WB_\*AGRICULTURE\* (7 codes) | 14,085 |
| shipping_insurance | MARITIME | 11,778 |

## Renamed / replaced / dropped

| Spec code | Finding | Action |
|---|---|---|
| `ECON_ENERGY` (crude) | Does not exist | **Replaced** with `ECON_DIESELPRICE` (163/day), `ECON_GASOLINEPRICE` (505), `ECON_HEATINGOILPRICE` (35) in crude_refined, and `ECON_NATGASPRICE` (45) in lng_gas |
| `WB_*OIL*` (crude) | Also matches SOIL codes (`WB_1913_SOIL_MANAGEMENT`, `WB_1001_SOIL_SALINITY`, …) | **Kept**, with `themes_exclude: ["*SOIL*"]` added |
| `ECON_*FOOD*` (fert/agri) | Only matches `ECON_DEVELOPMENTORGS_WORLD_FOOD_PROGRAM(ME)`. Those are WFP org tags, not food prices. | **Replaced** with `WB_199_FOOD_SECURITY` (628) and `TAX_FOODSTAPLES_GRAIN*` (838), `_WHEAT` (441), `_CORN` (339), `_MAIZE` (283), `_CEREALS` (231), `_SOYBEAN` (122), `_BARLEY` (112), `_RICE` (1,315) |
| `ENV_*FERTILIZ*` (fert/agri) | No such code | **Replaced** with `WB_*FERTILIZERS*` (`WB_175_FERTILIZERS`: 560/day; also `WB_2993/2994/2995` in lookup) |
| `TRANSPORT*` (shipping) | No code starts with TRANSPORT | **Dropped** |
| `ECON_TRADE*` (shipping) | Only `ECON_TRADE_DISPUTE` (tariff/trade wars, not shipping) | **Dropped** |
| `WB_*TRANSPORT*` (shipping) | 25+ codes, including air, road, rail, urban and non-motorized transport | **Narrowed** to `WB_1799_MARINE_TRANSPORT` (11/day), `WB_1941_WATERBORNE_TRANSPORT` (0/day; kept, costs nothing), `WB_794_FREIGHT_SERVICES` (23), `WB_793_TRANSPORT_AND_LOGISTICS_SERVICES` (4,017), `WB_1173_TRANSPORT_LOGISTICS_PROVIDERS` (27) |
| *(new)* shipping | Insurance had no theme | **Added** `WB_337_INSURANCE` (5,092/day) |

## Codes that were too broad (changes APPLIED 2026-11-15)

These codes exist, but on the test day they are the main cause of theme-only matches inside our zones:

| Bucket | Code | Records in our zones matched by this theme alone (no org, no keyword) | Problem |
|---|---|---|---|
| risk | CRISISLEX_CRISISLEXREC | 1,236 | Generic "crisis-relevant" tag |
| risk | CRISISLEX_C07_SAFETY | 1,032 | Generic |
| risk | CRISISLEX_C03_WELLBEING_HEALTH | 439 | Health news |
| risk | *(any CRISISLEX only)* | **892 of 2,513 risk records** | Records with no other risk signal |
| crude_refined | WB_507_ENERGY_AND_EXTRACTIVES | 383 | Any energy/mining story |
| fertilizer_agri | WB_435_AGRICULTURE_AND_FOOD_SECURITY, WB_1949_CLIMATE_SMART_AGRICULTURE | 244, 74 | Generic agriculture/climate |
| shipping_insurance | WB_337_INSURANCE | 85 | Health and car insurance as well |

Because CRISISLEX is so common, the "needs a market/risk match" rule (arabian_sea_lane, Red Sea name collision) is almost always satisfied. It barely filters anything.

**Applied:** in `risk`, replaced `CRISISLEX_*` with only `CRISISLEX_T03_DEAD`, `CRISISLEX_T02_INJURED` and `CRISISLEX_T04_INFRASTRUCTURE`. Made `WB_507_ENERGY_AND_EXTRACTIVES` (crude), `WB_435_AGRICULTURE_AND_FOOD_SECURITY` and `WB_1949_CLIMATE_SMART_AGRICULTURE` (fert/agri) and `WB_337_INSURANCE` (shipping) `themes_need_keyword`: they count only together with a keyword hit. Effect on the test day: risk records went from 2,513 to 856. The hand-labelled precision run should confirm this.
