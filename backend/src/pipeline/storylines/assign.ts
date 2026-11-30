/**
 * Automatic storyline assignment, pure. Ids are permanent: a story already in a storyline
 * stays there, new stories join the storyline of a linked story, and when one story links two
 * storylines the newer storyline is merged into the older (merged_into), never deleted.
 *
 * Stories are taken oldest first. An unassigned story:
 *   - linked to no assigned story but to another unassigned one: starts a new storyline
 *   - linked to one storyline: joins it
 *   - linked to several: joins the oldest, the others merge into it
 *   - linked to nothing: stays alone (a storyline needs two linked incidents)
 * Stories a user detached (blocked) are never placed automatically.
 */

export interface AssignStory {
  id: string;
  firstSeen: Date;
  title: string;
  entities: string[];
  /** Story centroid (unit vector); with minSimilarity, linked stories must be this close. */
  centroid?: number[];
  storylineId: string | null;
  blocked: boolean;
}

export interface AssignLine {
  id: string;
  createdAt: Date;
}

export interface AssignPlan {
  /** New storylines: key is a temporary id ("new:0", ...) used in joins and merges. */
  creates: { tempId: string; title: string }[];
  joins: { storyId: string; storylineId: string }[];
  merges: { from: string; into: string }[];
}

export interface LinkSig {
  entities: string[];
  centroid?: number[];
}

/**
 * Two stories belong to one storyline when they share at least minShared rare names AND their
 * centroids are at least minSimilarity alike. Names alone are not enough: they come from the
 * full article text, and roundups / live blogs name everyone ("bus crash in Ras Al Khaimah" and
 * "IRGC says tankers hit mines" shared rare names at 0.43 similarity; real members were >= 0.59
 * on the 15-day Hormuz data). Without centroids only the names count.
 */
export function linked(
  a: LinkSig,
  b: LinkSig,
  minShared: number,
  minSimilarity = 0,
): boolean {
  const s = new Set(a.entities);
  let n = 0;
  for (const e of b.entities) if (s.has(e)) n++;
  if (n < minShared) return false;
  if (!minSimilarity || !a.centroid || !b.centroid) return true;
  let dot = 0;
  for (let i = 0; i < a.centroid.length; i++)
    dot += a.centroid[i] * b.centroid[i];
  return dot >= minSimilarity;
}

export function planAssignments(
  stories: AssignStory[],
  lines: AssignLine[],
  minShared: number,
  minSimilarity = 0,
): AssignPlan {
  const plan: AssignPlan = { creates: [], joins: [], merges: [] };
  const order = new Map<string, number>(); // line id -> creation rank (older = smaller)
  [...lines]
    .sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    )
    .forEach((l, i) => order.set(l.id, i));
  const parent = new Map<string, string>(); // merged line -> line it merged into
  const root = (id: string): string => {
    let x = id;
    while (parent.has(x)) x = parent.get(x)!;
    return x;
  };
  const lineOf = new Map<string, string | null>(
    stories.map((s) => [s.id, s.storylineId]),
  );
  const sorted = [...stories].sort(
    (a, b) =>
      a.firstSeen.getTime() - b.firstSeen.getTime() || a.id.localeCompare(b.id),
  );
  for (const s of sorted) {
    if (s.storylineId || s.blocked) continue;
    const nbrs = sorted.filter(
      (o) =>
        o.id !== s.id && !o.blocked && linked(s, o, minShared, minSimilarity),
    );
    const found = [
      ...new Set(
        nbrs
          .map((o) => lineOf.get(o.id))
          .filter((x): x is string => !!x)
          .map(root),
      ),
    ].sort((a, b) => order.get(a)! - order.get(b)!);
    let target: string;
    if (found.length) {
      target = found[0];
      for (const other of found.slice(1)) {
        parent.set(other, target);
        plan.merges.push({ from: other, into: target });
      }
    } else if (nbrs.some((o) => !lineOf.get(o.id))) {
      target = `new:${plan.creates.length}`;
      order.set(target, order.size);
      plan.creates.push({ tempId: target, title: s.title });
    } else continue;
    lineOf.set(s.id, target);
    plan.joins.push({ storyId: s.id, storylineId: target });
  }
  // a join made before a later merge must land on the surviving line
  plan.joins = plan.joins.map((j) => ({
    ...j,
    storylineId: root(j.storylineId),
  }));
  // a storyline created in this pass and then merged need never exist
  plan.creates = plan.creates.filter((c) => !parent.has(c.tempId));
  plan.merges = plan.merges.filter((m) => !m.from.startsWith('new:'));
  return plan;
}
