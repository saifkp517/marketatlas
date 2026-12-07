/**
 * Anomaly detection on hourly headline volume.
 *
 * expected(t) = level(t) x hourFactor[hour of day] x weekdayFactor[weekday]
 *   hourFactor / weekdayFactor  medians of each hour's (day's) share across the complete days of
 *                               history, shrunk toward 1; weekday only with 14+ complete days
 *   level(t)                    median of the previous 72 hours of de-seasonalised counts
 *                               (it never sees hour t, and a median shrugs off earlier spikes)
 *   sigma(t)                    sqrt(expected) x k, k = robust (MAD) dispersion of the previous
 *                               72 hours of standardised residuals, at least 1 (Poisson floor)
 *   z(t)                        (observed - expected) / sigma
 * A spike is z >= 3 with at least 5 headlines and 3 more than expected. All of it is a
 * statistical estimate; the observed counts are measurements.
 */
import type { Pool } from 'pg';
import { madSigma, median } from './stats';
import { insufficient, meta, type Insufficient, type Meta, type Window } from './window';
import { backfillNote, readiness } from './readiness';

type Q = Pick<Pool, 'query'>;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const ANOMALY = {
  trailingHours: 72,
  minLevelHours: 12,
  minDispersionHours: 24,
  minHistoryHours: 48,
  weekdayMinDays: 14,
  zSpike: 3,
  zStrong: 5,
  zExtreme: 8,
  minObserved: 5,
  minExcess: 3,
  bandSigmas: 3,
  maxDispersion: 4,
};

export interface HourlyPoint {
  /** Start of the hour, epoch ms. */
  t: number;
  observed: number;
}

export interface Factors {
  hour: number[];
  weekday: number[] | null;
  completeDays: number;
  mode: 'flat' | 'hour' | 'hour_weekday';
}

const utcDay = (t: number) => Math.floor(t / DAY);
const utcHour = (t: number) => Math.floor((t % DAY) / HOUR);
const utcWeekday = (t: number) => (Math.floor(t / DAY) + 4) % 7; // 1970-01-01 was a Thursday

function normalise(f: number[]): number[] {
  const m = f.reduce((a, b) => a + b, 0) / f.length;
  return m > 0 ? f.map((x) => x / m) : f.map(() => 1);
}

/** Hour-of-day and weekday factors from the complete UTC days of a contiguous hourly series. */
export function seasonalFactors(points: HourlyPoint[]): Factors {
  const byDay = new Map<number, number[]>();
  for (const p of points) {
    const d = utcDay(p.t);
    const a = byDay.get(d) ?? [];
    a[utcHour(p.t)] = p.observed;
    byDay.set(d, a);
  }
  const days = [...byDay]
    .filter(([, a]) => a.length === 24 && a.every((x) => x !== undefined))
    .map(([d, a]) => ({ d, a, total: a.reduce((s, x) => s + x, 0) }))
    .filter((x) => x.total > 0);
  const flat: Factors = {
    hour: Array(24).fill(1),
    weekday: null,
    completeDays: days.length,
    mode: 'flat',
  };
  if (days.length < 2) return flat;

  const n = days.length;
  const hour = normalise(
    Array.from({ length: 24 }, (_, h) => {
      const med =
        median(days.map((x) => (x.a[h] * 24) / x.total)) ?? 1;
      return (n * med + 2) / (n + 2);
    }),
  );
  if (days.length < ANOMALY.weekdayMinDays) return { ...flat, hour, mode: 'hour' };

  const mean = days.reduce((s, x) => s + x.total, 0) / n;
  const byWd: number[][] = Array.from({ length: 7 }, () => []);
  for (const x of days) byWd[(x.d + 4) % 7].push(x.total / mean);
  if (byWd.some((w) => w.length < 2)) return { ...flat, hour, mode: 'hour' };
  const weekday = normalise(
    byWd.map((w) => ((w.length * (median(w) ?? 1)) + 1) / (w.length + 1)),
  );
  return { hour, weekday, completeDays: days.length, mode: 'hour_weekday' };
}

export interface ScoredPoint {
  t: number;
  observed: number;
  expected: number | null;
  lower: number | null;
  upper: number | null;
  z: number | null;
  flag: 'spike' | 'drop' | null;
  strength: 'moderate' | 'strong' | 'extreme' | null;
}

export function scoreSeries(
  points: HourlyPoint[],
  factors: Factors = seasonalFactors(points),
): ScoredPoint[] {
  const W = ANOMALY.trailingHours;
  const f = points.map((p) =>
    Math.max(
      0.25,
      factors.hour[utcHour(p.t)] *
        (factors.weekday ? factors.weekday[utcWeekday(p.t)] : 1),
    ),
  );
  const deseason = points.map((p, i) => p.observed / f[i]);
  const resid: (number | null)[] = [];
  const out: ScoredPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const past = deseason.slice(Math.max(0, i - W), i);
    const level = past.length >= ANOMALY.minLevelHours ? median(past) : null;
    const base: ScoredPoint = {
      t: points[i].t,
      observed: points[i].observed,
      expected: null,
      lower: null,
      upper: null,
      z: null,
      flag: null,
      strength: null,
    };
    if (level === null) {
      resid.push(null);
      out.push(base);
      continue;
    }
    const exp = Math.max(0.1, level * f[i]);
    const sd = Math.sqrt(Math.max(exp, 1));
    const e = (points[i].observed - exp) / sd;
    const pastE = resid.slice(Math.max(0, i - W), i).filter((x): x is number => x !== null);
    const k =
      pastE.length >= ANOMALY.minDispersionHours
        ? Math.min(ANOMALY.maxDispersion, Math.max(1, madSigma(pastE) ?? 1))
        : 1.25;
    const z = e / k;
    resid.push(e);
    const excess = points[i].observed - exp;
    let flag: ScoredPoint['flag'] = null;
    if (z >= ANOMALY.zSpike && points[i].observed >= ANOMALY.minObserved && excess >= ANOMALY.minExcess)
      flag = 'spike';
    else if (z <= -ANOMALY.zSpike && exp >= 8) flag = 'drop';
    out.push({
      ...base,
      expected: exp,
      lower: Math.max(0, exp - ANOMALY.bandSigmas * k * sd),
      upper: exp + ANOMALY.bandSigmas * k * sd,
      z,
      flag,
      strength:
        flag === 'spike'
          ? z >= ANOMALY.zExtreme
            ? 'extreme'
            : z >= ANOMALY.zStrong
              ? 'strong'
              : 'moderate'
          : null,
    });
  }
  return out;
}

export interface Episode {
  start: number;
  /** End of the last anomalous hour. */
  end: number;
  hours: number;
  peakAt: number;
  peakZ: number;
  observed: number;
  expected: number;
  strength: 'moderate' | 'strong' | 'extreme';
}

/** Runs of spike hours (a one-hour gap is bridged) with their peak and totals. */
export function episodes(scored: ScoredPoint[]): Episode[] {
  const out: Episode[] = [];
  let cur: Episode | null = null;
  let gap = 0;
  for (const p of scored) {
    if (p.flag === 'spike') {
      if (cur && gap <= 1) {
        cur.end = p.t + HOUR;
        cur.hours = Math.round((cur.end - cur.start) / HOUR);
        if ((p.z ?? 0) > cur.peakZ) {
          cur.peakZ = p.z!;
          cur.peakAt = p.t;
        }
      } else {
        if (cur) out.push(cur);
        cur = {
          start: p.t,
          end: p.t + HOUR,
          hours: 1,
          peakAt: p.t,
          peakZ: p.z!,
          observed: 0,
          expected: 0,
          strength: 'moderate',
        };
      }
      gap = 0;
    } else if (cur) {
      gap++;
      if (gap > 1) {
        out.push(cur);
        cur = null;
      }
    }
  }
  if (cur) out.push(cur);
  const byT = new Map(scored.map((p) => [p.t, p]));
  for (const e of out) {
    for (let t = e.start; t < e.end; t += HOUR) {
      const p = byT.get(t);
      if (p) {
        e.observed += p.observed;
        e.expected += p.expected ?? 0;
      }
    }
    e.strength =
      e.peakZ >= ANOMALY.zExtreme ? 'extreme' : e.peakZ >= ANOMALY.zStrong ? 'strong' : 'moderate';
  }
  return out;
}

export interface AnomalyResult {
  status: 'ready';
  meta: Meta;
  model: {
    mode: Factors['mode'];
    completeDays: number;
    trailingHours: number;
    zThreshold: number;
    minObserved: number;
  };
  series: {
    t: string;
    observed: number;
    expected: number | null;
    lower: number | null;
    upper: number | null;
    z: number | null;
    flag: 'spike' | 'drop' | null;
    strength: ScoredPoint['strength'];
    /** Burst alerts fired in this hour (the existing detector). */
    alerts: number;
  }[];
  episodes: {
    start: string;
    end: string;
    hours: number;
    peakAt: string;
    peakZ: number;
    observed: number;
    expected: number;
    strength: Episode['strength'];
  }[];
  totals: { observed: number; expected: number; spikeHours: number; dropHours: number };
  /** The still-running hour is left out: its count is not comparable with a whole hour. */
  partialHourExcluded: boolean;
}

const r2 = (x: number | null) => (x === null ? null : Math.round(x * 100) / 100);

export async function anomalies(
  pool: Q,
  projectId: string,
  w: Window,
): Promise<AnomalyResult | Insufficient> {
  const endHour = Math.floor(w.to.getTime() / HOUR) * HOUR;
  const partial = endHour < w.to.getTime();
  const { rows } = await pool.query<{ h: string; n: number }>(
    `SELECT floor(extract(epoch FROM ts) / 3600)::bigint AS h, count(*)::int AS n
       FROM article WHERE project_id = $1 AND ts IS NOT NULL AND ts < $2
      GROUP BY 1 ORDER BY 1`,
    [projectId, new Date(endHour)],
  );
  if (!rows.length) return insufficient('headlines with a timestamp');
  const first = Number(rows[0].h) * HOUR;
  const counts = new Map(rows.map((r) => [Number(r.h) * HOUR, r.n]));
  const points: HourlyPoint[] = [];
  for (let t = first; t < endHour; t += HOUR)
    points.push({ t, observed: counts.get(t) ?? 0 });
  if (points.length < ANOMALY.minHistoryHours)
    return insufficient(
      `at least ${ANOMALY.minHistoryHours} hours of headline history to estimate a baseline (this project has ${points.length})${backfillNote(await readiness(projectId))}`,
    );

  const factors = seasonalFactors(points);
  const scored = scoreSeries(points, factors).filter((p) => p.t >= w.from.getTime());
  if (!scored.some((p) => p.expected !== null))
    return insufficient('a longer history before this window to estimate a baseline');

  const alertRows = await pool.query<{ h: string; n: number }>(
    `SELECT floor(extract(epoch FROM slice_ts) / 3600)::bigint AS h, count(*)::int AS n
       FROM burst_alert WHERE project_id = $1 AND slice_ts >= $2 AND slice_ts < $3 GROUP BY 1`,
    [projectId, w.from, w.to],
  );
  const alerts = new Map(alertRows.rows.map((r) => [Number(r.h) * HOUR, r.n]));
  const eps = episodes(scored)
    .sort((a, b) => b.peakZ - a.peakZ)
    .slice(0, 10);
  const exp = scored.reduce((s, p) => s + (p.expected ?? 0), 0);
  return {
    status: 'ready',
    meta: meta(w),
    model: {
      mode: factors.mode,
      completeDays: factors.completeDays,
      trailingHours: ANOMALY.trailingHours,
      zThreshold: ANOMALY.zSpike,
      minObserved: ANOMALY.minObserved,
    },
    series: scored.map((p) => ({
      t: new Date(p.t).toISOString(),
      observed: p.observed,
      expected: r2(p.expected),
      lower: r2(p.lower),
      upper: r2(p.upper),
      z: r2(p.z),
      flag: p.flag,
      strength: p.strength,
      alerts: alerts.get(p.t) ?? 0,
    })),
    episodes: eps.map((e) => ({
      start: new Date(e.start).toISOString(),
      end: new Date(e.end).toISOString(),
      hours: e.hours,
      peakAt: new Date(e.peakAt).toISOString(),
      peakZ: r2(e.peakZ)!,
      observed: e.observed,
      expected: r2(e.expected)!,
      strength: e.strength,
    })),
    totals: {
      observed: scored.reduce((s, p) => s + p.observed, 0),
      expected: r2(exp)!,
      spikeHours: scored.filter((p) => p.flag === 'spike').length,
      dropHours: scored.filter((p) => p.flag === 'drop').length,
    },
    partialHourExcluded: partial,
  };
}
