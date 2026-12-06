/** Every tunable number of the watch lane in one place. */
export const WATCH_CONFIG = {
  jetstreamUrl: 'wss://jetstream2.us-east.bsky.network/subscribe',
  /** Jetstream caps wantedDids at 10k. */
  maxDids: 10_000,
  /** Reload the DID set this often; reconnect only if it changed. */
  didReloadMs: 60_000,
  reconnectMinMs: 1_000,
  reconnectMaxMs: 60_000,
  /** Persist the resume cursor at most this often. */
  cursorSaveMs: 10_000,
  /** On reconnect, rewind the cursor a little so no event is lost (duplicates are ignored). */
  cursorRewindUs: 5_000_000,

  /** Embed queued posts in micro-batches. */
  batchMs: 2_000,
  /** Same or near-identical text (cosine). Same account = one post; other accounts = flagged copy. */
  copyCosine: 0.92,
  /** Join an open cluster when centroid cosine reaches this. */
  clusterCosine: 0.75,
  /** Threshold from examples/negatives is clamped to this range; default without enough data. */
  thresholdMin: 0.45,
  thresholdMax: 0.8,
  thresholdDefault: 0.6,

  /** Haiku match check. */
  llmModel: 'claude-haiku-5-5',
  llmTimeoutMs: 45_000,
  /** Posts sent to the match check (newest first). */
  llmMaxPosts: 12,

  minAccounts: 1,
  maxAccounts: 200,
  bskyTimeoutMs: 15_000,
  previewMaxPostsPerAccount: 100,
} as const;
