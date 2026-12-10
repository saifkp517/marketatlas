import type { ArticleLocation } from '../../db/schema';
import type { GkgRecord } from '../../pipeline/classify/classify';

/** One article of a cluster, as stored in `article` (GDELT gives headlines, not bodies). */
export interface ClusterArticle {
  id: string;
  title: string;
  url: string;
  source: string;
  ts: Date | null;
  themes: string[];
  orgs: string[];
  locations: ArticleLocation[];
  /** gkg_record_id of the original when this row is a syndicated copy. */
  duplicateOf?: string | null;
  /** 384-d title embedding; when present the sampler picks headlines nearest the centroid. */
  embedding?: number[] | null;
}

/** One event: a story from the stories pipeline, or a mock in the harness. */
export interface Cluster {
  id: string;
  label?: string;
  articles: ClusterArticle[];
}

export function toRecord(a: ClusterArticle): GkgRecord {
  return {
    gkg_record_id: a.id,
    ts: a.ts,
    source: a.source,
    url: a.url,
    title: a.title,
    themes: new Set(a.themes),
    orgs: a.orgs,
    persons: [],
    tone: null,
    amounts: '',
    translated: false,
    locations: a.locations.map((l) => ({
      type: l.type,
      name: l.name,
      cc: l.cc,
      adm1: '',
      lat: l.lat ?? null,
      lon: l.lon ?? null,
      feature_id: '',
    })),
  };
}
