import { STORY_CONFIG } from '../stories/config';

/**
 * Every number the Story Observatory uses. The thresholds that also drive clustering are read
 * from STORY_CONFIG so the charts describe stories by the same rules that made them.
 */
export const OBS = {
  /** A story with no headline for this long is inactive (the pipeline's dormant rule). */
  inactiveHours: STORY_CONFIG.dormantHours,
  /** A story stops taking new headlines this long after its first one (attach.ts maxAgeHours). */
  attachCapHours: STORY_CONFIG.maxAgeHours,
  /** A quiet span less covered than this by ingested files is "unobserved", not inactive. */
  minQuietCoverage: 0.75,
  /** Frame (bucket) sizes tried in order: the first that keeps the range at maxFrames or fewer. */
  frameHours: [1, 2, 3, 6, 12, 24],
  maxFrames: 96,
  /** Colour slots (the categorical palette length on the frontend). */
  colors: 8,
  /** A new story avoids the colours of stories that had a headline this recently. */
  colorAliveHours: 24,
  network: {
    /** Draw an edge when centroid cosine reaches this (about the top 7% of story pairs). */
    edgeMin: 0.7,
    /** ...keeping at most this many strongest edges per node. */
    topK: 3,
    /** Nodes per frame: the active stories with the most headlines in the last inactiveHours. */
    maxNodes: 40,
    /** A node needs this many headlines (as of the frame). */
    minHeadlines: 2,
  },
  novelty: {
    /** An original headline less similar than this to every earlier headline of its story is new. */
    newBelow: STORY_CONFIG.attachThreshold,
    /** ...and at least this similar to one is a near-duplicate (the dedup threshold). */
    nearAtLeast: STORY_CONFIG.dupThreshold,
  },
  similar: { top: 8, minSim: 0.5, minHeadlines: 2 },
  leadLag: {
    /** Pairs of stories that each have this many headlines... */
    minHeadlines: 10,
    /** ...and overlap in time by this many hours, count as testable. */
    minOverlapHours: 48,
    /** A lead-lag matrix needs at least this many testable pairs. */
    minPairs: 20,
    /** Largest lag worth testing (hours)... */
    maxLagHours: 24,
    /** ...which needs groupings that span several times that: at least a week. */
    minSpanHours: 168,
  },
} as const;

export const HOUR_MS = 3_600_000;
export const FILE_MS = 15 * 60_000;
