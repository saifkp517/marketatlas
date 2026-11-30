/** Every number the story logic uses lives here, so tuning is a one-file change. */
export const STORY_CONFIG = {
  /** Attach when cosine(article, story centroid) + entity bonus reaches this. */
  attachThreshold: 0.75,
  /** Attach also requires cosine(article, story anchor) to reach this: the anchor is the founding headline. */
  anchorFloor: 0.65,
  /** Most a story can gain for rare places/orgs/persons it shares with the article (IDF-weighted). */
  entityBonus: 0.05,
  /** Summed IDF of the shared entities that earns the full entityBonus. */
  idfFull: 12,
  /** Only entities at least this rare (IDF >= idfMin) count; "Iran" or "Hormuz" never do. */
  idfMin: 3,
  /** IDF is counted over the project's articles from this many days before the article. */
  idfDays: 30,
  /** Added when the story and the article share a GDELT GlobalEventID. */
  eventBonus: 0.03,
  /** A story stops taking articles this many hours after its first one: a later incident is a new story. */
  maxAgeHours: 96,
  /** Stories scored per article: the nearest by centroid, then bonuses decide among them. */
  candidates: 20,
  /** An article this close to one already in the story is a copy: dup_count, not article_count. */
  dupThreshold: 0.9,
  /** Dedup before labeling and clustering (dedup.ts): a headline at least this similar to an
   *  original from the previous dedupWindowHours, with the same numbers, is a copy of it.
   *  24h, not more: on the 15-day Hormuz data, copies 1-2 days later were repeat events
   *  ("two tankers hit mines" on Nov 22 and again on Nov 24). */
  dedupThreshold: 0.9,
  dedupWindowHours: 24,
  /** Nearest originals above the threshold checked for matching numbers. */
  dedupCandidates: 5,
  /** A headline whose numbers differ from a story's founding headline (dedup.ts sameNumbers)
   *  may still join it within this many hours of the story's start (a toll update the same
   *  day), not later (a repeat event days later: "two tankers hit mines" again). */
  numbersLateJoinHours: 24,
  /** Candidates: active stories whose last_seen is within this many hours before the article. */
  windowHours: 72,
  /** Nightly: merge active stories in one project whose centroids are at least this close. */
  mergeThreshold: 0.85,
  /** ...and that started within this many hours of each other (same incident, different words)... */
  mergeGapHours: 12,
  /** ...and whose anchors are at least this close. */
  mergeAnchorFloor: 0.7,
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
