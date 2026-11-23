/** What a circle covers: ISO countries it touches (37 sample points) and the biggest named places in it. */
export type Coverage = { countries: string[]; places: string[] };

const OVERPASS = 'https://overpass-api.de/api/interpreter';
const LATIN = /^[\p{Script=Latin}\p{N}\s'’.\-()]+$/u;

export function offset(lat: number, lon: number, km: number, bearing: number) {
  const b = (bearing * Math.PI) / 180;
  return [
    lat + (km * Math.cos(b)) / 110.574,
    lon + (km * Math.sin(b)) / (111.32 * Math.cos((lat * Math.PI) / 180)),
  ] as const;
}

export function coverageQuery(lat: number, lon: number, km: number): string {
  const pts: (readonly [number, number])[] = [[lat, lon]];
  for (const f of [0.33, 0.66, 0.95])
    for (let b = 0; b < 360; b += 30) pts.push(offset(lat, lon, km * f, b));
  return `[out:json][timeout:25];
(${pts.map(([a, o]) => `is_in(${a.toFixed(4)},${o.toFixed(4)});`).join('')})->.a;
area.a["admin_level"="2"]["ISO3166-1"];
out tags;
node(around:${Math.round(km * 1000)},${lat.toFixed(4)},${lon.toFixed(4)})["place"~"^(city|town|island)$"]["name"];
out tags 60;`;
}

type El = { type: string; tags: Record<string, string> };

export function parseCoverage(elements: El[]): Coverage {
  const countries = new Set<string>();
  const places: { name: string; rank: number }[] = [];
  for (const el of elements) {
    const t = el.tags ?? {};
    if (el.type === 'area' && t['ISO3166-1']) countries.add(t['ISO3166-1']);
    if (el.type !== 'node') continue;
    const name =
      t['name:en'] || t.int_name || (LATIN.test(t.name ?? '') ? t.name : '');
    if (!name) continue;
    const pop = Number(t.population) || 0;
    const base = t.place === 'city' ? 2e9 : t.place === 'town' ? 1e9 : 0;
    places.push({ name, rank: base + pop });
  }
  places.sort((a, b) => b.rank - a.rank);
  return {
    countries: [...countries].sort(),
    places: [...new Set(places.map((p) => p.name))].slice(0, 12),
  };
}

/** Up to 3 tries: Overpass (and the first connection) fail now and then. */
export async function fetchCoverage(lat: number, lon: number, km: number) {
  for (let i = 0; ; i++) {
    try {
      return await fetchOnce(lat, lon, km);
    } catch (e) {
      if (i === 2) throw e;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
}

async function fetchOnce(
  lat: number,
  lon: number,
  km: number,
): Promise<Coverage> {
  const res = await fetch(OVERPASS, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': 'MarketAtlas/0.1 (zone coverage lookup)',
    },
    body: new URLSearchParams({ data: coverageQuery(lat, lon, km) }),
  });
  if (!res.ok) throw new Error(`overpass HTTP ${res.status}`);
  const body = (await res.json()) as { elements: El[] };
  return parseCoverage(body.elements);
}
