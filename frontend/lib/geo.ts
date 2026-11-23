import { apiUrl } from "@/lib/auth-client";

// Map helpers: place search (Nominatim), what a circle covers (our backend, via Overpass), ISO -> FIPS codes.
// Both services are free and rate-limited; calls here are debounced and few.

export const ZONE_COLORS = ["#e0a030", "#4cc38a", "#5b9cf5", "#e5484d", "#b07cf0", "#3fc7c0", "#f07ca8", "#c2c25b"];

// GDELT uses FIPS 10-4 country codes; OSM and Nominatim give ISO 3166. Only codes that differ.
const ISO_TO_FIPS: Record<string, string> = {
  AD: "AN", AG: "AC", AI: "AV", AQ: "AY", AS: "AQ", AT: "AU", AU: "AS", AW: "AA", AZ: "AJ", BA: "BK", BD: "BG", BF: "UV",
  BG: "BU", BH: "BA", BI: "BY", BJ: "BN", BM: "BD", BN: "BX", BO: "BL", BS: "BF", BW: "BC", BY: "BO", BZ: "BH", CC: "CK",
  CD: "CG", CF: "CT", CG: "CF", CH: "SZ", CI: "IV", CK: "CW", CL: "CI", CN: "CH", CR: "CS", CW: "UC", CX: "KT", CZ: "EZ",
  DE: "GM", DK: "DA", DM: "DO", DO: "DR", DZ: "AG", EE: "EN", EH: "WI", ES: "SP", GA: "GB", GB: "UK", GD: "GJ", GE: "GG",
  GF: "FG", GG: "GK", GM: "GA", GN: "GV", GQ: "EK", GS: "SX", GU: "GQ", GW: "PU", HN: "HO", HT: "HA", IE: "EI", IL: "IS",
  IQ: "IZ", IS: "IC", JP: "JA", KH: "CB", KI: "KR", KM: "CN", KN: "SC", KP: "KN", KR: "KS", KW: "KU", KY: "CJ", LB: "LE",
  LC: "ST", LI: "LS", LK: "CE", LR: "LI", LS: "LT", LT: "LH", LV: "LG", MA: "MO", MC: "MN", ME: "MJ", MG: "MA", MH: "RM",
  MM: "BM", MN: "MG", MO: "MC", MP: "CQ", MQ: "MB", MS: "MH", MU: "MP", MW: "MI", NA: "WA", NE: "NG", NG: "NI", NI: "NU",
  NU: "NE", OM: "MU", PA: "PM", PF: "FP", PG: "PP", PH: "RP", PM: "SB", PN: "PC", PR: "RQ", PS: "WE", PT: "PO", PW: "PS",
  PY: "PA", RS: "RI", RU: "RS", SB: "BP", SC: "SE", SD: "SU", SE: "SW", SG: "SN", SJ: "SV", SK: "LO", SN: "SG", SR: "NS",
  SS: "OD", ST: "TP", SV: "ES", SX: "NN", SZ: "WZ", TC: "TK", TD: "CD", TF: "FS", TG: "TO", TJ: "TI", TK: "TL", TL: "TT",
  TM: "TX", TN: "TS", TO: "TN", TR: "TU", TT: "TD", UA: "UP", VA: "VT", VG: "VI", VI: "VQ", VN: "VM", VU: "NH", YE: "YM",
  YT: "MF", ZA: "SF", ZM: "ZA", ZW: "ZI",
};
export const isoToFips = (iso: string) => ISO_TO_FIPS[iso.toUpperCase()] ?? iso.toUpperCase();

/** Point `km` away from (lat, lon) along `bearing` degrees. Flat-earth is fine at these sizes. */
export function offset(lat: number, lon: number, km: number, bearing: number): [number, number] {
  const b = (bearing * Math.PI) / 180;
  const dLat = (km * Math.cos(b)) / 110.574;
  const dLon = (km * Math.sin(b)) / (111.32 * Math.cos((lat * Math.PI) / 180));
  return [lat + dLat, lon + dLon];
}

export type SearchHit = { name: string; label: string; lat: number; lon: number; radiusKm: number };

export async function searchPlaces(q: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=en&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { signal });
  if (!res.ok) return [];
  const rows = (await res.json()) as { name: string; display_name: string; lat: string; lon: string; boundingbox: string[] }[];
  return rows.map((r) => {
    const [s, n, w, e] = r.boundingbox.map(Number);
    const lat = Number(r.lat);
    const halfDiag = Math.hypot((n - s) * 110.574, (e - w) * 111.32 * Math.cos((lat * Math.PI) / 180)) / 2;
    return {
      name: r.name || r.display_name.split(",")[0],
      label: r.display_name,
      lat,
      lon: Number(r.lon),
      radiusKm: Math.round(Math.min(400, Math.max(30, halfDiag))),
    };
  });
}

export type Coverage = { countries: string[]; places: string[] };

/** Countries (as GDELT FIPS codes) a circle touches and the biggest places in it. Looked up by our backend. */
export async function coverage(lat: number, lon: number, radiusKm: number, signal?: AbortSignal): Promise<Coverage> {
  const q = new URLSearchParams({ lat: lat.toFixed(4), lon: lon.toFixed(4), radiusKm: String(Math.round(radiusKm)) });
  const res = await fetch(`${apiUrl}/api/geo/coverage?${q}`, { credentials: "include", signal });
  if (!res.ok) throw new Error(`coverage ${res.status}`);
  const c = (await res.json()) as Coverage;
  return { countries: [...new Set(c.countries.map(isoToFips))].sort(), places: c.places };
}

/** Flag emoji from a FIPS code is not possible in general; show the code only. */
export const fmtCountries = (cs: string[]) => cs.join(" · ");
