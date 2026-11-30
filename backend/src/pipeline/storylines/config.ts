/**
 * Storylines v1: incident stories linked by shared rare entities (the signature from
 * scripts/storyline-export.ts), plus manual attach / detach.
 */
export const STORYLINE_CONFIG = {
  /** Stories (and entity rarity) considered, by first_seen. */
  lookbackDays: 35,
  /** An entity is rare if it is in at least rareMinStories stories and at most this share of them. */
  rareMaxShare: 0.2,
  rareMinStories: 2,
  /** ...but never fewer than this many stories (small projects). */
  rareFloor: 3,
  /** Strongest rare entities kept per story (by article mentions). */
  topEntities: 12,
  /** Two incident stories are linked when they share at least this many rare entities. */
  minShared: 2,
  /** ...and their centroids are at least this similar (see assign.ts linked). */
  minSimilarity: 0.55,
};
export type StorylineConfig = typeof STORYLINE_CONFIG;
