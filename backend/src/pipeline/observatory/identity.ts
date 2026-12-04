/**
 * Which story a headline belonged to at a given moment. Pure.
 *
 * Attach (stories/attach.ts) assigns every headline once, in time order, so a headline's story is
 * known the moment it arrives: its ARRIVAL story. The one later change is the nightly merge, which
 * moves an absorbed story's headlines onto the survivor (article.story_id is overwritten) and
 * records merged_into / merged_at. So the story a headline belongs to at time t is its arrival
 * story, followed through every merge that had happened by t; never through a later one.
 */

export interface Merge {
  into: string;
  at: number;
}

/** The story `id` is part of at time t: follow merged_into while the merge happened at or before t. */
export function storyAt(
  merges: ReadonlyMap<string, Merge>,
  id: string,
  t: number,
): string {
  let s = id;
  for (let guard = 0; guard < 64; guard++) {
    const m = merges.get(s);
    if (!m || m.at > t) return s;
    s = m.into;
  }
  return s;
}

/** Every story that is (or was merged into) `root` by time t, root included. */
export function groupAt(
  merges: ReadonlyMap<string, Merge>,
  ids: Iterable<string>,
  root: string,
  t: number,
): string[] {
  const out: string[] = [];
  for (const id of ids) if (storyAt(merges, id, t) === root) out.push(id);
  return out;
}

export interface SavedMembership {
  /** The absorbed story. */
  id: string;
  mergedAt: number;
  /** Headline ids saved for it before the merge (story_rank_day.article_ids), or null if none. */
  saved: string[] | null;
  /** When `saved` was taken (the end of its day); -Infinity when nothing was saved. */
  savedAt: number;
  /** Its hourly sizes (story_snapshot: articles + copies) from savedAt to the merge, oldest first. */
  snapshots: { at: number; n: number }[];
}

export interface Reconstruction {
  /** gkg_record_id -> arrival story, for the headlines moved by a merge. */
  arrival: Map<string, string>;
  /** Per merge: how many of the absorbed story's headlines were recovered. */
  merges: {
    id: string;
    into: string;
    mergedAt: number;
    recovered: number;
    expected: number | null;
    exact: boolean;
  }[];
}

/**
 * Headlines that arrived after the saved membership: between two hourly snapshots of the absorbed
 * story, its size grew by delta. When exactly `delta` unassigned headlines of the merged group
 * arrived in that interval, they are all its own; when delta is 0, none are; otherwise the hour
 * stays unresolved (the survivor grew in the same hour). Pure.
 */
export function assignByDeltas(
  candidates: { id: string; ts: number }[],
  snaps: { at: number; n: number }[],
): { ids: string[]; unresolved: number } {
  const ids: string[] = [];
  let unresolved = 0;
  for (let i = 0; i + 1 < snaps.length; i++) {
    const delta = snaps[i + 1].n - snaps[i].n;
    if (delta <= 0) continue;
    const inside = candidates.filter(
      (c) => c.ts >= snaps[i].at && c.ts < snaps[i + 1].at,
    );
    if (inside.length === delta) ids.push(...inside.map((c) => c.id));
    else unresolved += delta;
  }
  return { ids, unresolved };
}

/**
 * Recover the arrival story of the headlines a merge moved: first from the membership saved
 * before it (story_rank_day), then hour by hour from its snapshot sizes (assignByDeltas).
 * Merges are applied newest first so an older merge (deeper in a chain) has the last word.
 * A saved id that is not in the absorbed story's group any more is skipped. A merge is exact
 * when the recovered count matches the story's size at its last snapshot before the merge.
 */
export function reconstructArrival(
  saved: SavedMembership[],
  merges: ReadonlyMap<string, Merge>,
  currentStory: ReadonlyMap<string, string>,
  times: ReadonlyMap<string, number> = new Map(),
): Reconstruction {
  const arrival = new Map<string, string>();
  const out: Reconstruction['merges'] = [];
  const order = [...saved].sort((a, b) => b.mergedAt - a.mergedAt);
  for (const m of order) {
    const into = merges.get(m.id)?.into ?? '';
    // the root the absorbed story ended up in, as the database has it now
    const root = storyAt(merges, m.id, Infinity);
    let recovered = 0;
    for (const aid of m.saved ?? []) {
      const cur = currentStory.get(aid);
      if (cur === undefined || storyAt(merges, cur, Infinity) !== root)
        continue;
      arrival.set(aid, m.id);
      recovered++;
    }
    const snaps = m.snapshots;
    const expected = snaps.length ? snaps[snaps.length - 1].n : null;
    if (snaps.length && expected !== recovered) {
      // the baseline: what was saved, as of when it was saved
      const base = { at: m.savedAt, n: m.saved ? recovered : 0 };
      const cands: { id: string; ts: number }[] = [];
      for (const [aid, cur] of currentStory) {
        const ts = times.get(aid);
        if (
          ts === undefined ||
          arrival.has(aid) ||
          storyAt(merges, cur, Infinity) !== root
        )
          continue;
        if (ts >= base.at && ts < snaps[snaps.length - 1].at)
          cands.push({ id: aid, ts });
      }
      for (const aid of assignByDeltas(cands, [
        base,
        ...snaps.filter((x) => x.at > base.at),
      ]).ids) {
        arrival.set(aid, m.id);
        recovered++;
      }
    }
    out.push({
      id: m.id,
      into,
      mergedAt: m.mergedAt,
      recovered,
      expected,
      exact: expected !== null && expected === recovered,
    });
  }
  out.sort((a, b) => a.mergedAt - b.mergedAt);
  return { arrival, merges: out };
}
