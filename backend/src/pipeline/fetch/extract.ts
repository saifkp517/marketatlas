/** Turn a GKG file's text into the articles one project keeps. Pure, no I/O. */
import type { schema } from '../../db/client';
import { classify, parseLine, prefilter } from '../classify/classify';
import type { Rules } from '../classify/classify';

export type Article = typeof schema.article.$inferInsert;

const uniq = (xs: Iterable<string>) => [...new Set(xs)].filter(Boolean).sort();

/** The classifier only decides keep or drop; the article keeps raw GDELT fields. */
export function extract(
  text: string,
  projectId: string,
  fileStamp: string,
  rules: Rules,
): { lines: number; articles: Article[] } {
  const articles: Article[] = [];
  const seen = new Set<string>();
  let lines = 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    lines++;
    if (!prefilter(line, rules)) continue;
    const rec = parseLine(line);
    if (!rec?.gkg_record_id || seen.has(rec.gkg_record_id)) continue;
    if (!classify(rec, rules).length) continue;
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
  return { lines, articles };
}
