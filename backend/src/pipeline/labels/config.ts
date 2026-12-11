/** Incident / commentary labeling. See labeler.ts. */
export const LABEL_CONFIG = {
  /** Exact OpenRouter model id. Pinned: never a "latest" alias. */
  jevModel: 'typesafe/jev-1.14',
  /** Development stand-in for Jev (NODE_ENV other than production) and the one-liner model; exact ids. */
  claudeModel: 'claude-sonnet-5-5',
  summaryModel: 'claude-haiku-5-5',
  /**
   * A story is an incident if at least one headline is an incident at this confidence or more.
   * Also the low-confidence mark (second check in week 2). MUST match the 0.7 in the
   * story_label_current view (migration 20261130105651_article_labels).
   */
  storyIncidentMin: 0.7,
  /** Story one-liners are regenerated when the story has grown to this multiple. */
  growthFactor: 3,
  /** Headlines labeled per project per fetch-loop call, so one call never stalls the worker. */
  maxPerRun: 100,
  timeoutMs: 30_000,
};
export type LabelConfig = typeof LABEL_CONFIG;
