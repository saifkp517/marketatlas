import type { Draft } from "@/lib/projects";

// Starter configs. Picking one opens the editor pre-filled; users change anything.
type Zone = { lat: number; lon: number; radius_km: number; names: string[]; countries: string[] };

function draftFor(zones: Record<string, Zone>, buckets: Record<string, { themes: string[]; keywords: string[] }>): Draft {
  const countries = [...new Set(Object.values(zones).flatMap((z) => z.countries))];
  return {
    backfillDays: 7,
    zones: {
      zone_groups: { main: Object.keys(zones) },
      zones: Object.fromEntries(
        Object.entries(zones).map(([k, z]) => [k, { circle: { lat: z.lat, lon: z.lon, radius_km: z.radius_km }, names: z.names }]),
      ),
      prefilter_country_codes: countries,
      coord_location_types: [3, 4],
    },
    markets: { buckets },
  };
}

const shipping = {
  risk: { themes: ["MARITIME", "MILITARY", "TERROR"], keywords: ["tanker", "attack", "seized", "drone"] },
  trade: { themes: ["WB_698_TRADE", "ECON_OILPRICE"], keywords: ["shipping", "freight", "insurance", "rerouted"] },
};

export const TEMPLATES: { id: string; name: string; blurb: string; draft: Draft }[] = [
  {
    id: "hormuz",
    name: "Strait of Hormuz",
    blurb: "Oil tankers, Iran, Gulf shipping",
    draft: draftFor(
      { hormuz_core: { lat: 26.55, lon: 56.3, radius_km: 150, names: ["Strait of Hormuz", "Hormuz", "Bandar Abbas"], countries: ["IR", "MU", "AE"] } },
      shipping,
    ),
  },
  {
    id: "red-sea",
    name: "Red Sea / Bab el-Mandeb",
    blurb: "Houthi attacks, Suez traffic",
    draft: draftFor(
      { bab_el_mandeb: { lat: 12.6, lon: 43.4, radius_km: 200, names: ["Bab el-Mandeb", "Red Sea", "Hodeidah", "Aden"], countries: ["YM", "DJ", "ER"] } },
      shipping,
    ),
  },
  {
    id: "taiwan",
    name: "Taiwan Strait",
    blurb: "PLA drills, chips, shipping lanes",
    draft: draftFor(
      { taiwan_strait: { lat: 24.3, lon: 119.6, radius_km: 250, names: ["Taiwan Strait", "Taipei", "Kaohsiung", "Fujian"], countries: ["TW", "CH"] } },
      {
        risk: { themes: ["MILITARY", "MARITIME"], keywords: ["drills", "blockade", "warship", "incursion"] },
        chips: { themes: ["WB_698_TRADE", "EPU_CATS_TRADE_POLICY"], keywords: ["semiconductor", "TSMC", "export controls"] },
      },
    ),
  },
];
