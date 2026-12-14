/**
 * Metadata projects: a deterministic filter on GDELT's own GKG fields plus the static
 * supply-chain graph (../../supply-chain/lng-graph.ts). No embeddings, no zones.
 *
 * English only (not machine-translated, Latin-script title). Then a record is kept when
 *
 *   Tier 1: the title, URL or a V2Organization contains a keyword ("LNG", "FSRU", ...)
 *           AND a theme is in Group A (domain) or Group B (disruption);
 *   Tier 2: it names a tracked graph node AND the theme fits the node:
 *           liquefaction plant or regas terminal -> Group A,
 *           chokepoint -> Group A or Group B.
 *
 * A node is named when one of its aliases is in the title, a V2Locations name or a
 * V2Organization; one of its operators is a V2Organization; or, if `node_radius_km` is set,
 * a V2Location (city or landmark) sits within that radius.
 *
 * V2Themes come in as `THEME,offset;...`; parseLine already strips the offsets into a Set.
 * Pure: no I/O. The fetcher (../fetch/fetch.service.ts) feeds corpus records into MetadataCollector.
 */
import {
  fnmatchcase,
  haversineKm,
  isLatinTitle,
  namePattern,
  parseLine,
  urlSlug,
} from '../classify/classify';
import type { GkgRecord } from '../classify/classify';
import { articleLocations } from '../fetch/extract';
import type { Article } from '../fetch/extract';
import {
  NODE_ALIASES,
  NODE_OPERATORS,
  NODE_TITLE_ALIASES,
  NODES,
} from '../../supply-chain/lng-graph';
import type { NodeId } from '../../supply-chain/lng-graph';

/** Shape stored in project_config.metadata. Theme entries are fnmatch globs. */
export interface MetadataConfig {
  /** Group A: what the story is about. */
  domain_themes: string[];
  /** Group B: what happened. Only counts with a keyword or a chokepoint. */
  disruption_themes: string[];
  /** Tier 1 words, whole-word and case-insensitive in title, URL and V2Organizations. */
  keywords?: string[];
  /** Coordinate radius around each node; 0 (default) = off. GDELT pins most stories to a
   * city centre, so a radius mostly catches the city next door (Rio for Guanabara, Medway
   * for Isle of Grain): on 2026-12-09 data every radius-only hit was noise. */
  node_radius_km?: number;
  /** Location types used for coordinate matches. Default [3, 4] (city, landmark):
   * country and region centroids would match anything in that country. */
  coord_location_types?: number[];
}

/** Node kinds the filter tracks; gas fields only matter through the plant they feed. */
const TRACKED = new Set(['liquefaction', 'chokepoint', 'regas']);

interface NodeRule {
  id: NodeId;
  chokepoint: boolean;
  lat: number;
  lon: number;
  aliasRe: RegExp | null;
  titleAliasRe: RegExp | null;
  operatorRe: RegExp | null;
}

export interface MetadataRules {
  domain: string[];
  disruption: string[];
  keywordRe: RegExp | null;
  nodes: NodeRule[];
  radiusKm: number;
  coordTypes: Set<number>;
}

/** Why a record was kept; for logs, tests and later alerting. */
export interface MetadataHit {
  tier1: boolean;
  /** Nodes that passed tier 2, with how each was named ("title", "loc:...", "org:...", "near:..."). */
  nodes: { id: NodeId; how: string }[];
  domainThemes: string[];
  disruptionThemes: string[];
}

/** Throws on a config the filter can't run. */
export function buildMetadataRules(cfg: MetadataConfig): MetadataRules {
  const domain = (cfg?.domain_themes ?? []).filter(Boolean);
  const disruption = (cfg?.disruption_themes ?? []).filter(Boolean);
  if (!domain.length)
    throw new Error('metadata.domain_themes needs at least one theme');
  const nodes: NodeRule[] = [];
  for (const id of Object.keys(NODES) as NodeId[]) {
    const n = NODES[id];
    if (!TRACKED.has(n.kind)) continue;
    nodes.push({
      id,
      chokepoint: n.kind === 'chokepoint',
      lat: n.lat,
      lon: n.lon,
      aliasRe: namePattern(NODE_ALIASES[id] ?? []),
      titleAliasRe: namePattern(NODE_TITLE_ALIASES[id] ?? []),
      operatorRe: namePattern(NODE_OPERATORS[id] ?? []),
    });
  }
  return {
    domain,
    disruption,
    keywordRe: namePattern(cfg.keywords ?? []),
    nodes,
    radiusKm: cfg.node_radius_km ?? 0,
    coordTypes: new Set(cfg.coord_location_types ?? [3, 4]),
  };
}

const matching = (themes: Set<string>, globs: string[]) =>
  [...themes].filter((t) => globs.some((g) => fnmatchcase(t, g)));

/** How the record names this node, or null. */
function nameNode(
  rec: GkgRecord,
  n: NodeRule,
  r: MetadataRules,
): string | null {
  if (n.aliasRe?.test(rec.title) || n.titleAliasRe?.test(rec.title))
    return 'title';
  for (const o of rec.orgs) {
    if (n.operatorRe?.test(o)) return `org:${o}`;
    if (n.aliasRe?.test(o)) return `org:${o}`;
  }
  for (const l of rec.locations) {
    if (n.aliasRe?.test(l.name)) return `loc:${l.name}`;
    if (
      r.radiusKm > 0 &&
      l.lat !== null &&
      l.lon !== null &&
      r.coordTypes.has(l.type) &&
      haversineKm(l.lat, l.lon, n.lat, n.lon) <= r.radiusKm
    )
      return `near:${l.name}`;
  }
  return null;
}

/** The hit if the record passes, else null. Language is checked by the caller. */
export function matchMetadata(
  rec: GkgRecord,
  r: MetadataRules,
): MetadataHit | null {
  const domainThemes = matching(rec.themes, r.domain);
  const disruptionThemes = matching(rec.themes, r.disruption);
  if (!domainThemes.length && !disruptionThemes.length) return null;

  const kw = r.keywordRe;
  const tier1 = Boolean(
    kw &&
    (kw.test(rec.title) ||
      kw.test(urlSlug(rec.url)) ||
      rec.orgs.some((o) => kw.test(o))),
  );
  const nodes: MetadataHit['nodes'] = [];
  for (const n of r.nodes) {
    // Terminals need a domain theme; a chokepoint also takes a disruption theme.
    if (!domainThemes.length && !n.chokepoint) continue;
    const how = nameNode(rec, n, r);
    if (how) nodes.push({ id: n.id, how });
  }
  if (!tier1 && !nodes.length) return null;
  return { tier1, nodes, domainThemes, disruptionThemes };
}

const uniq = (xs: Iterable<string>) => [...new Set(xs)].filter(Boolean).sort();

/** Streams a GKG file's lines and keeps the records that pass. */
export class MetadataCollector {
  readonly articles: Article[] = [];
  readonly hits = new Map<string, MetadataHit>();
  lines = 0;
  english = 0;
  private readonly seen = new Set<string>();

  constructor(
    private readonly projectId: string,
    private readonly fileStamp: string,
    private readonly rules: MetadataRules,
  ) {}

  push(line: string): void {
    if (!line) return;
    this.lines++;
    const rec = parseLine(line);
    if (rec) this.pushRecord(rec);
  }

  /** One parsed record (from a GKG line, or rebuilt from a corpus row by the fetcher). */
  pushRecord(rec: GkgRecord): void {
    if (!rec.gkg_record_id || this.seen.has(rec.gkg_record_id)) return;
    if (rec.translated || !rec.title.trim() || !isLatinTitle(rec.title)) return;
    this.seen.add(rec.gkg_record_id);
    this.english++;
    const hit = matchMetadata(rec, this.rules);
    if (!hit) return;
    this.hits.set(rec.gkg_record_id, hit);
    this.articles.push({
      projectId: this.projectId,
      gkgRecordId: rec.gkg_record_id,
      fileStamp: this.fileStamp,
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
    });
  }
}
