/**
 * Settings read from the environment, validated once at startup. A bad value is a ConfigError
 * with the variable name in the message; the CLI prints it and exits with code 2. Pure: every
 * function takes the env object, so tests need no process state. Empty strings count as unset
 * (an `.env` copied from `.env.example` has blank lines).
 */
export const DEFAULT_DAYS = 15;
/** GDELT keeps every GKG file, but 90 days x 96 files is already a corpus of tens of millions. */
export const MAX_CORPUS_DAYS = 90;

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {}

const raw = (env: Env, name: string) => {
  const v = env[name]?.trim();
  return v ? v : undefined;
};

/** Integer in [min, max]; `def` when the variable is unset. */
export function intSetting(
  value: string | undefined,
  name: string,
  def: number,
  min: number,
  max: number,
): number;
export function intSetting(
  value: string | undefined,
  name: string,
  def: undefined,
  min: number,
  max: number,
): number | undefined;
export function intSetting(
  value: string | undefined,
  name: string,
  def: number | undefined,
  min: number,
  max: number,
): number | undefined {
  const v = value?.trim();
  if (!v) return def;
  if (!/^[+-]?\d+$/.test(v))
    throw new ConfigError(`${name} must be an integer, got "${v}"`);
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new ConfigError(
      `${name} must be an integer from ${min} to ${max}, got ${v}`,
    );
  return n;
}

export interface SearchSettings {
  /** Hamming cutoff on the 512 sign bits. Loose on purpose: unrelated titles sit near 256. */
  hammingMax: number;
  /** results returned after the cosine rerank */
  k: number;
  /** nearest candidates the Hamming scan hands to the rerank */
  maxCandidates: number;
  /** drop hits below this cosine; null = off */
  minCosine: number | null;
}

export const SEARCH_DEFAULTS: SearchSettings = {
  hammingMax: 200,
  k: 30,
  maxCandidates: 500,
  minCosine: null,
};

export function cosineSetting(
  value: string | undefined,
  name: string,
): number | null {
  const v = value?.trim();
  if (!v || /^(off|none|false)$/i.test(v)) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < -1 || n > 1)
    throw new ConfigError(
      `${name} must be a number from -1 to 1 (or "off"), got "${v}"`,
    );
  return n;
}

/** Search tuning; `over` are the per-call overrides (CLI flags), as raw strings. */
export function searchSettings(
  env: Env,
  over: Partial<
    Record<'hamming' | 'k' | 'candidates' | 'minCosine', string>
  > = {},
): SearchSettings {
  const d = SEARCH_DEFAULTS;
  return {
    hammingMax: intSetting(
      over.hamming ?? env.SEARCH_HAMMING_MAX,
      over.hamming !== undefined ? '--hamming' : 'SEARCH_HAMMING_MAX',
      d.hammingMax,
      0,
      512,
    ),
    k: intSetting(
      over.k ?? env.SEARCH_K,
      over.k !== undefined ? '--k' : 'SEARCH_K',
      d.k,
      1,
      100,
    ),
    maxCandidates: intSetting(
      over.candidates ?? env.SEARCH_MAX_CANDIDATES,
      over.candidates !== undefined ? '--candidates' : 'SEARCH_MAX_CANDIDATES',
      d.maxCandidates,
      1,
      10_000,
    ),
    minCosine: cosineSetting(
      over.minCosine ?? env.SEARCH_MIN_COSINE,
      over.minCosine !== undefined ? '--min-cosine' : 'SEARCH_MIN_COSINE',
    ),
  };
}

export type MemoryMode = 'auto' | 'low' | 'normal';

/** What the user asked for in memory terms; resolved against the host in memory.ts. */
export interface MemorySettings {
  mode: MemoryMode;
  /** CORPUS_MAX_RSS_MB; undefined = derived from available memory */
  maxRssMb?: number;
  /** explicit batch sizes; each beats the profile's value */
  ingestBatch?: number;
  expireBatch?: number;
  embedBatch?: number;
  embedInFlight?: number;
  /** pause after the memory threshold was crossed, before checking again */
  pauseMs: number;
}

export interface Config {
  databaseUrl?: string;
  openaiApiKey?: string;
  days: number;
  intervalMinutes: number;
  search: SearchSettings;
  memory: MemorySettings;
}

export function loadConfig(env: Env = process.env): Config {
  const mode = (raw(env, 'CORPUS_MEMORY') ?? 'auto').toLowerCase();
  if (mode !== 'auto' && mode !== 'low' && mode !== 'normal')
    throw new ConfigError(
      `CORPUS_MEMORY must be auto, low or normal, got "${mode}"`,
    );
  return {
    databaseUrl: raw(env, 'DATABASE_URL'),
    openaiApiKey: raw(env, 'OPENAI_API_KEY'),
    days: intSetting(
      env.CORPUS_DAYS,
      'CORPUS_DAYS',
      DEFAULT_DAYS,
      1,
      MAX_CORPUS_DAYS,
    ),
    intervalMinutes: intSetting(
      env.CORPUS_INTERVAL_MINUTES,
      'CORPUS_INTERVAL_MINUTES',
      15,
      1,
      1440,
    ),
    search: searchSettings(env),
    memory: {
      mode,
      maxRssMb: intSetting(
        env.CORPUS_MAX_RSS_MB,
        'CORPUS_MAX_RSS_MB',
        undefined,
        64,
        1_048_576,
      ),
      ingestBatch: intSetting(
        env.CORPUS_INGEST_BATCH,
        'CORPUS_INGEST_BATCH',
        undefined,
        1,
        20_000,
      ),
      expireBatch: intSetting(
        env.CORPUS_EXPIRE_BATCH,
        'CORPUS_EXPIRE_BATCH',
        undefined,
        1,
        100_000,
      ),
      // OpenAI accepts at most 2048 inputs per embeddings request
      embedBatch: intSetting(
        env.CORPUS_EMBED_BATCH,
        'CORPUS_EMBED_BATCH',
        undefined,
        1,
        2048,
      ),
      embedInFlight: intSetting(
        env.CORPUS_EMBED_IN_FLIGHT,
        'CORPUS_EMBED_IN_FLIGHT',
        undefined,
        1,
        8,
      ),
      pauseMs: intSetting(
        env.CORPUS_MEMORY_PAUSE_MS,
        'CORPUS_MEMORY_PAUSE_MS',
        2000,
        0,
        60_000,
      ),
    },
  };
}

export function requireDatabaseUrl(cfg: Config): string {
  if (!cfg.databaseUrl)
    throw new ConfigError('DATABASE_URL is not set (see .env.example)');
  return cfg.databaseUrl;
}
