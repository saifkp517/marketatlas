/** Turn a GKG file's lines into the articles one project keeps. Pure, no I/O. */
import type { schema } from '../../db/client';
import { classify, parseLine, prefilter } from '../classify/classify';
import type { GkgRecord, Location, Rules } from '../classify/classify';
import type { ArticleLocation } from '../../db/schema';
import { failedStage, noDrops } from '../filters/filters';
import type { DropCounts } from '../filters/filters';
import type { Stage } from '../filters/config';

export type Article = typeof schema.article.$inferInsert;

/** A record the filter dropped at stages 2-4 (stage 1 is not recorded). */
export interface DroppedSample {
  gkgRecordId: string;
  title: string;
  url: string;
  stage: Exclude<Stage, 'location'>;
}

/** Most dropped samples kept per stage per slice (counts in `dropped` stay exact). */
export const DROPPED_SAMPLE_CAP = 100;

const uniq = (xs: Iterable<string>) => [...new Set(xs)].filter(Boolean).sort();

/**
 * The relevance filter decides keep or drop (stage 1 is classify(), stages 2-4 are in filters/);
 * the article keeps raw GDELT fields. `dropped` counts, per stage, the records that got as far as
 * being parsed: lines the cheap prefilter rejects are not counted.
 *
 * Feed it one line at a time (`push`), so the worker can stream a file without holding it.
 */
export class Extractor {
  readonly articles: Article[] = [];
  readonly dropped: DropCounts = noDrops();
  readonly droppedSamples: DroppedSample[] = [];
  lines = 0;
  private readonly seen = new Set<string>();
  private readonly sampled: Record<string, number> = {};

  constructor(
    private readonly projectId: string,
    private readonly fileStamp: string,
    private readonly rules: Rules,
  ) {}

  push(line: string): void {
    if (!line) return;
    this.lines++;
    if (!prefilter(line, this.rules)) return;
    const rec = parseLine(line);
    if (rec) this.pushRecord(rec);
  }

  /** One parsed record (from a GKG line, or rebuilt from a corpus row). */
  pushRecord(rec: GkgRecord): void {
    if (!rec.gkg_record_id || this.seen.has(rec.gkg_record_id)) return;
    const rows = classify(rec, this.rules);
    if (!rows.length) {
      this.dropped.location++;
      return;
    }
    const stage = failedStage(
      rec,
      rows.map((r) => r.zone),
      this.rules,
    );
    if (stage) {
      this.dropped[stage]++;
      if (
        (this.sampled[stage] = (this.sampled[stage] ?? 0) + 1) <=
        DROPPED_SAMPLE_CAP
      )
        this.droppedSamples.push({
          gkgRecordId: rec.gkg_record_id,
          title: rec.title,
          url: rec.url,
          stage,
        });
      return;
    }
    this.seen.add(rec.gkg_record_id);
    this.articles.push(articleFromRecord(this.projectId, this.fileStamp, rec));
  }
}

/** The article row a project stores for a kept record. */
export function articleFromRecord(
  projectId: string,
  fileStamp: string,
  rec: GkgRecord,
): Article {
  return {
    projectId,
    gkgRecordId: rec.gkg_record_id,
    fileStamp,
    ts: rec.ts,
    source: rec.source,
    url: rec.url,
    title: rec.title,
    countries: uniq(rec.locations.map((l) => l.cc)),
    places: uniq(rec.locations.map((l) => l.name)),
    locations: articleLocations(rec.locations),
    themes: uniq(rec.themes),
    orgs: uniq(rec.orgs),
    persons: uniq(rec.persons),
    tone: rec.tone,
  };
}

/** Whole-text convenience over Extractor (tests, scripts). */
export function extract(
  text: string,
  projectId: string,
  fileStamp: string,
  rules: Rules,
): {
  lines: number;
  articles: Article[];
  dropped: DropCounts;
  droppedSamples: DroppedSample[];
} {
  const ex = new Extractor(projectId, fileStamp, rules);
  for (const line of text.split('\n')) ex.push(line);
  return {
    lines: ex.lines,
    articles: ex.articles,
    dropped: ex.dropped,
    droppedSamples: ex.droppedSamples,
  };
}

/** Geocoded places of a GKG record, one per name, without coordinates-less ones. */
export function articleLocations(locs: Location[]): ArticleLocation[] {
  const out = new Map<string, ArticleLocation>();
  for (const l of locs)
    if (l.lat !== null && l.lon !== null && !out.has(l.name))
      out.set(l.name, {
        name: l.name,
        cc: l.cc,
        type: l.type,
        lat: l.lat,
        lon: l.lon,
      });
  return [...out.values()];
}
