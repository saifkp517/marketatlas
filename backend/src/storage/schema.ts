// The shared corpus: every English GKG headline of the last 15 days, slimmed and deduplicated,
// for all projects to backfill from (src/pipeline/corpus/). Not scoped to a project or workspace.
import { sql } from 'drizzle-orm';
import {
  bigint,
  bit,
  boolean,
  halfvec,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  real,
} from 'drizzle-orm/pg-core';
import type { ArticleLocation } from '../db/schema';

/** A geocoded place; adm1 and fid (GDELT feature id) on rows ingested since projects read the corpus. */
export interface CorpusLocation extends ArticleLocation {
  adm1?: string;
  fid?: string;
}

/** One row per distinct normalized headline. title_hash = first 8 bytes of sha256, signed. */
export const corpusTitle = pgTable(
  'corpus_title',
  {
    titleHash: bigint('title_hash', { mode: 'bigint' }).primaryKey(),
    title: text('title').notNull(),
    firstSeen: timestamp('first_seen', { withTimezone: true }).notNull(),
    lastSeen: timestamp('last_seen', { withTimezone: true }).notNull(),
    /** text-embedding-3-small at 512 dims, unit length; read only for reranking (embed.ts) */
    embedding: halfvec('embedding', { dimensions: 512 }),
    /** 1-bit copy: bit i = 1 when component i > 0; scanned for candidates */
    embBits: bit('emb_bits', { dimensions: 512 }),
    embeddedAt: timestamp('embedded_at', { withTimezone: true }),
    /** GDELT (FIPS) country codes of its articles' locations, merged on every sighting */
    countries: text('countries')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t) => [
    index('corpus_title_last_seen_idx').on(t.lastSeen),
    // also: corpus_title_scan_idx ON (last_seen) INCLUDE (title_hash, emb_bits, countries), the covering
    // index for the candidate scan. In migration drizzle/*_scan_index by hand: Drizzle cannot
    // express INCLUDE. VACUUM after each run keeps the scan index-only (corpus.service.ts).
    // pending rows; no vector index on purpose (search = bit scan after a date filter)
    index('corpus_title_pending_idx')
      .on(t.firstSeen)
      .where(sql`${t.embedding} IS NULL`),
  ],
);

/** One row per distinct normalized URL. published_at is the GKG file's timestamp. */
export const corpusArticle = pgTable(
  'corpus_article',
  {
    urlHash: bigint('url_hash', { mode: 'bigint' }).primaryKey(),
    titleHash: bigint('title_hash', { mode: 'bigint' })
      .notNull()
      .references(() => corpusTitle.titleHash),
    url: text('url').notNull(),
    source: text('source').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
    locations: jsonb('locations').$type<CorpusLocation[]>().notNull(),
    themes: text('themes').array().notNull(),
    /** GKG record id: the key project articles use (null on rows ingested before it was kept) */
    gkgRecordId: text('gkg_record_id'),
    orgs: text('orgs')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    persons: text('persons')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    tone: real('tone'),
  },
  (t) => [
    index('corpus_article_published_at_idx').on(t.publishedAt),
    index('corpus_article_title_hash_idx').on(t.titleHash),
  ],
);

/** One row per GKG file ingested; a file is never ingested twice. */
export const corpusIngestLog = pgTable('corpus_ingest_log', {
  fileStamp: text('file_stamp').primaryKey(),
  rowsRead: integer('rows_read').notNull(),
  english: integer('english').notNull(),
  articlesNew: integer('articles_new').notNull(),
  urlsRepeated: integer('urls_repeated').notNull(),
  titlesNew: integer('titles_new').notNull(),
  titlesRepeated: integer('titles_repeated').notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/** One search of the corpus (search.ts): saved before searching, filled in after. */
export const corpusQuery = pgTable(
  'corpus_query',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    question: text('question').notNull(),
    topic: text('topic').notNull(),
    days: integer('days').notNull(),
    candidates: integer('candidates'),
    results: integer('results'),
    /** title_hash of each result, in rank order */
    resultHashes: bigint('result_hashes', { mode: 'bigint' }).array(),
    summary: text('summary'),
    summaryOk: boolean('summary_ok'),
    timingsMs: jsonb('timings_ms').$type<Record<string, number>>(),
    error: text('error'),
    /** the workspace that searched (no FK: the corpus is global) */
    organizationId: text('organization_id'),
    /** who called: 'mcp' (workspace gateway) | 'agent' (in-app) | 'test' */
    source: text('source').$type<'mcp' | 'agent' | 'chat' | 'test'>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index('corpus_query_created_at_idx').on(t.createdAt)],
);
