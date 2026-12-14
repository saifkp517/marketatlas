/**
 * Low-RAM behaviour. The target VPS has 512 MB shared with Postgres, so the corpus job must
 * degrade instead of being OOM-killed halfway through a file:
 *
 *   1. at startup, pick batch sizes from a profile (low / normal) by what the host has
 *   2. while running, a MemoryGuard compares rss and heap use with a ceiling; crossing it means
 *      flush the batch, halve every batch size, pause, and if still over, stop the run (the file
 *      is not marked ingested, so the next run retries it)
 *   3. allocation failures (ENOMEM, Postgres 53200, V8 "Invalid string length"...) are told apart
 *      from other errors so a file or an embed batch can be retried once, smaller
 *
 * Everything that decides something is a pure function of its inputs (probe, env) so it is
 * testable without a 512 MB machine.
 */
import { freemem, totalmem } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import type { MemorySettings } from './config.ts';

const MB = 1024 * 1024;

export interface BatchSizes {
  /** records per ingest write */
  ingest: number;
  /** rows per expiry DELETE */
  expire: number;
  /** titles per embeddings request */
  embed: number;
  /** embeddings requests at once */
  inFlight: number;
}

export type ProfileName = 'low' | 'normal';

/** normal = the sizes the app ran with; low = about a fifth of the memory per step. */
export const PROFILES: Record<ProfileName, BatchSizes> = {
  normal: { ingest: 1000, expire: 5000, embed: 1000, inFlight: 2 },
  low: { ingest: 200, expire: 1000, embed: 200, inFlight: 1 },
};

/** Batches never shrink below this: smaller only adds round trips without saving memory. */
export const FLOORS: BatchSizes = {
  ingest: 50,
  expire: 250,
  embed: 25,
  inFlight: 1,
};

/** What the host offers, in bytes. */
export interface Probe {
  /** physical RAM, or the container limit when one is set and smaller */
  totalBytes: number;
  /** memory the OS says can be used without swapping */
  availableBytes: number;
  /** v8 heap_size_limit: the old-space ceiling (--max-old-space-size or the host default) + young room */
  heapLimitBytes: number;
  /** this process's resident set right now */
  rssBytes: number;
}

export function readProbe(): Probe {
  const total = totalmem();
  // unconstrained hosts report a huge number (2^64); only a smaller value is a real cgroup limit
  const limit = process.constrainedMemory();
  return {
    totalBytes: limit > 0 && limit < total ? limit : total,
    availableBytes: Math.min(process.availableMemory?.() ?? freemem(), total),
    heapLimitBytes: getHeapStatistics().heap_size_limit,
    rssBytes: process.memoryUsage.rss(),
  };
}

/** Below any of these the host gets the low profile in `auto` mode. */
export const LOW_TOTAL_BYTES = 1536 * MB;
export const LOW_AVAILABLE_BYTES = 400 * MB;
/** V8 old-space ceiling (what --max-old-space-size sets) below which auto picks low. */
export const LOW_HEAP_BYTES = 256 * MB;
/** v8's heap_size_limit is the old-space ceiling plus this room for the young generation. */
const YOUNG_RESERVE = 192 * MB;

/** The --max-old-space-size the process runs with, from what v8 reports. */
export const oldSpaceBytes = (p: Probe) =>
  Math.max(64 * MB, p.heapLimitBytes - YOUNG_RESERVE);

export interface Resolved {
  profile: ProfileName;
  /** why the profile was chosen, for the startup log */
  reason: string;
  sizes: BatchSizes;
  maxRssBytes: number;
  heapLimitBytes: number;
  probe: Probe;
}

const mb = (b: number) => `${Math.round(b / MB)} MB`;

/** Profile for `auto`: low when total RAM, free RAM or the heap ceiling is small. */
export function chooseProfile(
  mode: MemorySettings['mode'],
  p: Probe,
): { profile: ProfileName; reason: string } {
  if (mode !== 'auto')
    return { profile: mode, reason: `CORPUS_MEMORY=${mode}` };
  const why: string[] = [];
  if (p.totalBytes < LOW_TOTAL_BYTES) why.push(`total RAM ${mb(p.totalBytes)}`);
  if (p.availableBytes < LOW_AVAILABLE_BYTES)
    why.push(`available RAM ${mb(p.availableBytes)}`);
  if (oldSpaceBytes(p) < LOW_HEAP_BYTES)
    why.push(`heap limit ${mb(oldSpaceBytes(p))}`);
  return why.length
    ? { profile: 'low', reason: `auto: ${why.join(', ')} is small` }
    : {
        profile: 'normal',
        reason: `auto: ${mb(p.totalBytes)} RAM, ${mb(p.availableBytes)} available, heap limit ${mb(oldSpaceBytes(p))}`,
      };
}

/**
 * Default rss ceiling: three quarters of the RAM the process may use, but no more than what is
 * free now plus what it already holds (Postgres and the OS need the rest). Never below 128 MB.
 */
export function defaultMaxRssBytes(p: Probe): number {
  const share = p.totalBytes * 0.75;
  const free = p.rssBytes + p.availableBytes * 0.85;
  return Math.max(128 * MB, Math.floor(Math.min(share, free)));
}

export function resolveMemory(
  s: MemorySettings,
  p: Probe = readProbe(),
): Resolved {
  const { profile, reason } = chooseProfile(s.mode, p);
  const base = PROFILES[profile];
  const sizes: BatchSizes = {
    ingest: s.ingestBatch ?? base.ingest,
    expire: s.expireBatch ?? base.expire,
    embed: s.embedBatch ?? base.embed,
    inFlight: s.embedInFlight ?? base.inFlight,
  };
  return {
    profile,
    reason,
    sizes,
    maxRssBytes: s.maxRssMb ? s.maxRssMb * MB : defaultMaxRssBytes(p),
    heapLimitBytes: oldSpaceBytes(p),
    probe: p,
  };
}

/** Each size halved, never below its floor. Pure. */
export function halve(s: BatchSizes): BatchSizes {
  const h = (v: number, floor: number) => Math.max(floor, Math.floor(v / 2));
  return {
    ingest: h(s.ingest, FLOORS.ingest),
    expire: h(s.expire, FLOORS.expire),
    embed: h(s.embed, FLOORS.embed),
    inFlight: h(s.inFlight, FLOORS.inFlight),
  };
}

export const sameSizes = (a: BatchSizes, b: BatchSizes) =>
  a.ingest === b.ingest &&
  a.expire === b.expire &&
  a.embed === b.embed &&
  a.inFlight === b.inFlight;

/**
 * The batch sizes of a run, shared by ingest, expiry and embedding and read fresh at every
 * step, so a shrink takes effect on the next batch. Stays shrunk for the life of the process.
 */
export class Sizing {
  cur: BatchSizes;
  /** how many times it was shrunk, for the run summary */
  shrinks = 0;
  constructor(start: BatchSizes) {
    this.cur = { ...start };
  }
  /** Halves everything. False when it was already at the floor. */
  shrink(): boolean {
    const next = halve(this.cur);
    if (sameSizes(next, this.cur)) return false;
    this.cur = next;
    this.shrinks++;
    return true;
  }
}

/** The run cannot go on within the memory ceiling; thrown after one shrink and one pause. */
export class MemoryLimitError extends Error {}

export interface Usage {
  rss: number;
  heapUsed: number;
}

export interface GuardOpts {
  maxRssBytes: number;
  heapLimitBytes: number;
  pauseMs: number;
  /** share of the heap ceiling that counts as "over" */
  heapShare?: number;
  sample?: () => Usage;
  sleep?: (ms: number) => Promise<void>;
  /** only set when node runs with --expose-gc */
  gc?: () => void;
}

/** Compares live usage with the ceilings. `sample`/`sleep` are injectable for tests. */
export class MemoryGuard {
  readonly maxRssBytes: number;
  readonly heapBytes: number;
  readonly pauseMs: number;
  private readonly sample: () => Usage;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly gc?: () => void;

  constructor(o: GuardOpts) {
    this.maxRssBytes = o.maxRssBytes;
    this.heapBytes = o.heapLimitBytes * (o.heapShare ?? 0.85);
    this.pauseMs = o.pauseMs;
    this.sample =
      o.sample ??
      (() => {
        const m = process.memoryUsage();
        return { rss: m.rss, heapUsed: m.heapUsed };
      });
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.gc = o.gc ?? (globalThis as { gc?: () => void }).gc;
  }

  /** Why usage is over the ceiling, or null when it is not. */
  over(): string | null {
    const u = this.sample();
    if (u.rss > this.maxRssBytes)
      return `rss ${mb(u.rss)} > limit ${mb(this.maxRssBytes)}`;
    if (u.heapUsed > this.heapBytes)
      return `heap ${mb(u.heapUsed)} > ${mb(this.heapBytes)}`;
    return null;
  }

  /** Pauses briefly (letting V8 collect), then reports whether usage is back under the ceiling. */
  async recovered(): Promise<boolean> {
    this.gc?.();
    if (this.pauseMs > 0) await this.sleep(this.pauseMs);
    this.gc?.();
    return this.over() === null;
  }
}

/**
 * The shared reaction to a crossed ceiling: shrink the batches, pause, and throw
 * MemoryLimitError if usage is still over. `flush` writes out whatever the caller holds
 * first (the current ingest batch), because that is the memory the pause can release.
 * Returns the reason when it reacted, null when memory is fine.
 */
export async function relieve(
  guard: MemoryGuard,
  sizing: Sizing,
  flush: () => Promise<void>,
  log: (msg: string) => void,
): Promise<string | null> {
  const why = guard.over();
  if (!why) return null;
  await flush();
  const shrunk = sizing.shrink();
  log(
    `memory: ${why}; batches ${shrunk ? 'halved' : 'already at the floor'} (${fmtSizes(sizing.cur)}), pausing ${guard.pauseMs} ms`,
  );
  if (!(await guard.recovered()))
    throw new MemoryLimitError(
      `still over the memory limit after a pause (${guard.over()})`,
    );
  return why;
}

export const fmtSizes = (s: BatchSizes) =>
  `ingest ${s.ingest}, expire ${s.expire}, embed ${s.embed} x ${s.inFlight}`;

/**
 * True for allocation failures worth a smaller retry: ENOMEM from the OS, Postgres out_of_memory
 * (SQLSTATE 53200, or its message), and the RangeErrors V8 throws when a string, array or buffer
 * cannot be allocated. A fatal "heap out of memory" aborts the process and cannot be caught,
 * which is what the heap check in MemoryGuard is for.
 */
export function isOomError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const code = (e as { code?: unknown }).code;
  if (code === 'ENOMEM' || code === '53200' || code === 'ERR_BUFFER_TOO_LARGE')
    return true;
  if (e instanceof RangeError)
    return /invalid (string|array|typed array) length|array buffer allocation failed|out of memory/i.test(
      e.message,
    );
  return /out of memory|ENOMEM|cannot allocate memory|memory allocation failed/i.test(
    e.message,
  );
}
