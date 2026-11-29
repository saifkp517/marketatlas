/** Every number the story logic uses lives here, so tuning is a one-file change. */
export const STORY_CONFIG = {
  /** Attach when cosine(article, story centroid) + entity bonus reaches this. */
  attachThreshold: 0.75,
  /** Attach also requires cosine(article, story anchor) to reach this: the anchor is the founding headline. */
  anchorFloor: 0.6,
  /** Added to the score when the story shares a place or an org with the article. */
  entityBonus: 0.05,
  /** An article this close to one already in the story is a copy: dup_count, not article_count. */
  dupThreshold: 0.9,
  /** Candidates: active stories whose last_seen is within this many hours before the article. */
  windowHours: 72,
  /** Nightly: merge active stories in one project whose centroids are at least this close. */
  mergeThreshold: 0.85,
  /** Nightly: active stories not seen for this many hours go dormant. */
  dormantHours: 72,
  /** Centroid memory: an article's weight halves every this many hours. */
  centroidHalfLifeHours: 24,
  /** Titles per embedder call. */
  embedBatch: 64,
  /** Ranking: recency term is exp(-hours since last_seen / this). */
  recencyDecayHours: 24,
  /** Nightly job time, UTC hour. */
  nightlyHourUtc: 3,
};

export type StoryConfig = typeof STORY_CONFIG;
