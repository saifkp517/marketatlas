/** Turn a GKG file's text into the articles one project keeps. Pure, no I/O. */
import type { schema } from '../../db/client';
import { classify, parseLine, prefilter } from '../classify/classify';
import type { Rules } from '../classify/classify';
import { failedStage, noDrops } from '../filters/filters';
import type { DropCounts } from '../filters/filters';

export type Article = typeof schema.article.$inferInsert;

const uniq = (xs: Iterable<string>) => [...new Set(xs)].filter(Boolean).sort();

/**
 * The relevance filter decides keep or drop (stage 1 is classify(), stages 2-4 are in filters/);
 * the article keeps raw GDELT fields. `dropped` counts, per stage, the records that got as far as
 * being parsed: lines the cheap prefilter rejects are not counted.
 */
export function extract(
  text: string,
  projectId: string,
  fileStamp: string,
  rules: Rules,
): { lines: number; articles: Article[]; dropped: DropCounts } {
  const articles: Article[] = [];
  const seen = new Set<string>();
  const dropped = noDrops();
  let lines = 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    lines++;
    if (!prefilter(line, rules)) continue;
    const rec = parseLine(line);
    if (!rec?.gkg_record_id || seen.has(rec.gkg_record_id)) continue;
    const rows = classify(rec, rules);
    if (!rows.length) {
      dropped.location++;
      continue;
    }
    const stage = failedStage(
      rec,
      rows.map((r) => r.zone),
      rules,
    );
    if (stage) {
      dropped[stage]++;
      continue;
    }
    seen.add(rec.gkg_record_id);
    articles.push({
      projectId,
      gkgRecordId: rec.gkg_record_id,
      fileStamp,
      ts: rec.ts,
      source: rec.source,
      url: rec.url,
      title: rec.title,
      countries: uniq(rec.locations.map((l) => l.cc)),
      places: uniq(rec.locations.map((l) => l.name)),
      themes: uniq(rec.themes),
      orgs: uniq(rec.orgs),
    });
  }
  return { lines, articles, dropped };
}
