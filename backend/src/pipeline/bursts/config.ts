/** Every number the burst detectors and alerts use lives here, so tuning is a one-file change. */
export const BURST_CONFIG = {
  // ---------------------------------------------------------------- baseline
  /** Fit window: the project's last this-many days of 15-min slices. */
  fitDays: 30,
  /** Fewer days of data than this: expected = level x hourOfDay only (no weekday factor). */
  minDaysForWeekday: 7,
  /** Fewer days of data than this: expected = level (flat). */
  minDaysForHour: 1,
  /** Pseudo-count in the factor smoothing: factor = ((sum+k)/(n+k)) / ((total+k)/(N+k)). */
  smoothing: 1,
  /** Project expected per slice never goes below this (a dead project stays testable). */
  projectExpectedFloor: 0.1,
  /** Refit early when this many more ok slices exist than the last fit used (backfill grew). */
  refitIfSlicesGrewBy: 192,
  /** Nightly refit time, UTC hour. */
  refitHourUtc: 3,

  // ------------------------------------------------------------------ stories
  /** Story baseline = max(this, story EWMA of its own slice counts) x hourOfDay[h]. */
  storyExpectedFloor: 0.5,
  /** EWMA weight of the newest slice count. */
  ewmaAlpha: 0.2,

  // ------------------------------------------------------ Poisson (kind=spike)
  /** Window length in slices (4 x 15 min = 60 min). */
  spikeSlices: 4,
  /** Fire when P(X >= observed) is below this ... */
  spikeLuck: 0.005,
  /** ... and at least this many articles were seen in the window. */
  spikeMinObserved: 5,
  /**
   * After a spike alert, the same scope (project or story) sends no further spike alert for
   * this many slices: the 60-min window overlaps the next 3 checks, so one burst would
   * otherwise alert up to 4 times. Detections are still recorded. Building alerts are unaffected.
   */
  spikeCooldownSlices: 3,

  // ----------------------------------------------------- CUSUM (kind=building)
  /**
   * score = max(0, score + count - expected - slack); fire when score >= limit; reset to 0.
   * slack = max(slackFloor, slackSigma * sqrt(expected)); limit = max(limitFloor, limitSigma * sqrt(expected)).
   * The brief's first guess (slack 0.5 x expected, limit 4 x expected) scales with the mean, so at
   * a normal of 12 it needs a slice above 18 to move at all and 48 of excess to fire: the steady
   * 17-19 run never fires. Scaling with the Poisson standard deviation (sqrt of expected) instead
   * gives, at 12: slack 1.73, limit 13.9; 12,25,12,10 peaks at 11.3 (no fire), and
   * 17,18,17,19,18,19 reaches 16.1 on the fourth slice (fires).
   */
  slackFloor: 1,
  slackSigma: 0.5,
  limitFloor: 8,
  limitSigma: 4,

  // ------------------------------------------------------------------- alerts
  /** Story-level alerts only for this many top-ranked stories of the project (rank.ts). */
  storyAlertTopN: 2,
  /** Longest names of outlets listed in an alert. */
  alertOutlets: 3,
  /** A slice older than this (minutes) when processed only warms state; it never alerts. */
  maxAlertAgeMinutes: 90,
};

export type BurstConfig = typeof BURST_CONFIG;
