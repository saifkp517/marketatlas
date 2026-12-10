/**
 * Step 1: the bouncer. Deterministic: the sampled headlines go through the chain's metadata
 * filter (pipeline/metadata/filter.ts), the same gate ingest uses.
 *
 *  relevant  = at least one sampled article passes the filter: a Group A or B theme, plus an
 *              LNG keyword (tier 1) or a node name (tier 2)
 *  seeds     = graph nodes named by a sampled article that passes tier 2
 *              (terminal/plant: name + domain theme; chokepoint: name + domain or disruption)
 *
 * No seeds → the cluster is dropped, even if it is about LNG in general: an alert must sit
 * on the graph. Weak seeds count only when a sampled headline also passes tier 1 (an LNG
 * keyword): a node named only through an operator in V2Orgs, or a plant/terminal named only
 * through GDELT's location/org tags and never in a headline.
 */
import {
  matchMetadata,
  type MetadataHit,
  type MetadataRules,
} from '../../pipeline/metadata/filter';
import type { Sample } from './sampler';
import { toRecord } from './types';

export interface SeedNode {
  id: string;
  /** How it was named, per article: "title", "org:QatarEnergy", "loc:Ras Laffan". */
  evidence: { articleId: string; how: string }[];
}

export type Verdict =
  | {
      pass: true;
      seeds: SeedNode[];
      hits: (MetadataHit & { articleId: string })[];
    }
  | {
      pass: false;
      reason: string;
      hits: (MetadataHit & { articleId: string })[];
    };

export function bounce(s: Sample, rules: MetadataRules): Verdict {
  if (!s.articles.length)
    return { pass: false, reason: 'no distinct headlines', hits: [] };
  const hits = s.articles.flatMap((a) => {
    const h = matchMetadata(toRecord(a), rules);
    return h ? [{ ...h, articleId: a.id }] : [];
  });
  if (!hits.length)
    return {
      pass: false,
      reason:
        'not LNG/energy/shipping: no sampled headline passes the theme + keyword gate',
      hits,
    };

  const seeds = new Map<string, SeedNode>();
  for (const h of hits)
    for (const n of h.nodes) {
      const s = seeds.get(n.id) ?? { id: n.id, evidence: [] };
      s.evidence.push({ articleId: h.articleId, how: n.how });
      seeds.set(n.id, s);
    }
  if (!seeds.size)
    return {
      pass: false,
      reason: 'about LNG but names no node on the graph',
      hits,
    };
  // Weak evidence needs an LNG keyword (tier 1) somewhere in the sample:
  //  - any node named only by an operator in V2Orgs (market wraps list Woodside, Origin);
  //  - a plant or terminal never named in a headline, only by GDELT's location or org tags
  //    (local news geotags Karratha on a climate-policy story). A chokepoint location tag
  //    stays enough: the filter already required a domain or disruption theme with it.
  const lngNamed = hits.some((h) => h.tier1);
  const chokepoint = new Set(
    rules.nodes.filter((n) => n.chokepoint).map((n) => n.id as string),
  );
  let reason = '';
  for (const [id, s] of seeds) {
    if (lngNamed) break;
    if (s.evidence.every((e) => e.how.startsWith('org:'))) {
      seeds.delete(id);
      reason ||= 'only an operator name in the orgs, and no LNG keyword';
    } else if (
      !chokepoint.has(id) &&
      !s.evidence.some((e) => e.how === 'title')
    ) {
      seeds.delete(id);
      reason ||=
        'plant/terminal only in GDELT location or org tags, not in a headline, and no LNG keyword';
    }
  }
  if (!seeds.size) return { pass: false, reason, hits };
  // Most-named node first.
  return {
    pass: true,
    seeds: [...seeds.values()].sort(
      (a, b) => b.evidence.length - a.evidence.length,
    ),
    hits,
  };
}
