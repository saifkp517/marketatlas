// The setup editor's model, and how it maps to the backend's zones/markets config.
import type { Draft } from "@/lib/projects";
import { ZONE_COLORS } from "@/lib/geo";

export type Zone = {
  id: string;
  label: string;
  lat: number;
  lon: number;
  radiusKm: number;
  names: string[];
  color: string;
  countries: string[]; // derived (FIPS), never edited by hand
};

export type Bucket = { id: string; name: string; themes: string[]; keywords: string[] };

export type EditorState = { zones: Zone[]; buckets: Bucket[]; backfillDays: number };

export const uid = () => Math.random().toString(36).slice(2, 10);
export const nextColor = (zones: Zone[]) => ZONE_COLORS[zones.length % ZONE_COLORS.length];

/** "Strait of Hormuz" -> "strait_of_hormuz"; config keys must be plain. */
const slug = (s: string, fallback: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || fallback;

type ZonesCfg = {
  zones?: Record<string, { circle?: { lat: number; lon: number; radius_km: number }; names?: string[] }>;
  prefilter_country_codes?: string[];
};
type MarketsCfg = { buckets?: Record<string, { themes?: string[]; keywords?: string[] }> };

/** Rebuild the editor from a saved draft (ours has `editor`; templates only have zones/markets). */
export function fromDraft(d: (Draft & { editor?: EditorState }) | null): EditorState {
  if (d?.editor) return d.editor;
  const zc = (d?.zones ?? {}) as ZonesCfg;
  const mc = (d?.markets ?? {}) as MarketsCfg;
  const zones: Zone[] = [];
  for (const [key, z] of Object.entries(zc.zones ?? {})) {
    if (!z.circle) continue;
    zones.push({
      id: uid(),
      label: key.replace(/_/g, " "),
      lat: z.circle.lat,
      lon: z.circle.lon,
      radiusKm: z.circle.radius_km,
      names: z.names ?? [],
      color: nextColor(zones),
      countries: [],
    });
  }
  const buckets = Object.entries(mc.buckets ?? {}).map(([name, b]) => ({
    id: uid(),
    name,
    themes: b.themes ?? [],
    keywords: b.keywords ?? [],
  }));
  return { zones, buckets, backfillDays: d?.backfillDays ?? 7 };
}

/** What the draft endpoint stores: the editor (for reopening) plus the config launch validates. */
export function toDraft(s: EditorState): Draft & { editor: EditorState } {
  const keys = new Set<string>();
  const key = (base: string) => {
    let k = base;
    for (let i = 2; keys.has(k); i++) k = `${base}_${i}`;
    keys.add(k);
    return k;
  };
  const zoneEntries = s.zones.map((z, i) => [
    key(slug(z.label, `zone_${i + 1}`)),
    { circle: { lat: round(z.lat), lon: round(z.lon), radius_km: Math.round(z.radiusKm) }, names: z.names },
  ]);
  keys.clear();
  return {
    editor: s,
    backfillDays: s.backfillDays,
    zones: {
      zone_groups: { main: zoneEntries.map(([k]) => k) },
      zones: Object.fromEntries(zoneEntries),
      prefilter_country_codes: [...new Set(s.zones.flatMap((z) => z.countries))].sort(),
      coord_location_types: [3, 4],
    },
    markets: {
      buckets: Object.fromEntries(
        s.buckets.map((b, i) => [key(slug(b.name, `bucket_${i + 1}`)), { themes: b.themes, keywords: b.keywords }]),
      ),
    },
  };
}

const round = (n: number) => Math.round(n * 1e4) / 1e4;

/** Reasons the project can't launch yet, in the order a user would fix them. */
export function missing(name: string, s: EditorState): string[] {
  const out: string[] = [];
  if (!name.trim()) out.push("a name");
  if (!s.zones.length) out.push("a zone");
  else if (s.zones.some((z) => !z.names.length)) out.push("a place name in every zone");
  if (!s.buckets.some((b) => b.themes.length || b.keywords.length)) out.push("a theme or keyword");
  return out;
}

export const BUCKET_TEMPLATES: { name: string; themes: string[]; keywords: string[] }[] = [
  { name: "Security risk", themes: ["MILITARY", "ARMEDCONFLICT", "TERROR", "KILL"], keywords: ["attack", "strike", "missile", "drone"] },
  { name: "Shipping disruption", themes: ["MARITIME", "MARITIME_INCIDENT", "MARITIME_PIRACY"], keywords: ["tanker", "vessel", "seized", "rerouted", "freight"] },
  { name: "Energy", themes: ["ENV_OIL", "ENV_NATURALGAS", "ECON_OILPRICE", "FUELPRICES"], keywords: ["crude", "LNG", "pipeline", "refinery"] },
];
