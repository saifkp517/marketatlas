// Semantic projects: a project defined by texts (buckets of example headlines), not GDELT
// theme codes. A project with at least one bucket is semantic; zones/markets projects have none.
// Matching rule: pipeline/semantic/match.ts. Creation is switched off until it is rebuilt on the corpus.
import {
  boolean,
  index,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { project } from './schema';

const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

// One topic inside a semantic project. threshold = min cosine to its nearest example to keep a
// headline (a keyword hit skips it); set once at creation from the examples' own spread.
export const projectBucket = pgTable(
  'project_bucket',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    keywords: text('keywords').array().notNull(),
    threshold: real('threshold').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('project_bucket_project_idx').on(t.projectId)],
);

// A labeled headline of a bucket. 'example' = on topic; 'negative' = close but off topic (a
// headline must be nearer an example than any negative to be kept).
// Embedding: same vector(384) encoding as article.embedding (stories/vectors.ts toSql/fromSql).
export const bucketExample = pgTable(
  'bucket_example',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bucketId: uuid('bucket_id')
      .notNull()
      .references(() => projectBucket.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['example', 'negative'] }).notNull(),
    title: text('title').notNull(),
    embedding: vector('embedding', { dimensions: 384 }).notNull(),
    source: text('source', { enum: ['web', 'gdelt_doc', 'local', 'user'] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('bucket_example_bucket_idx').on(t.bucketId)],
);

// Which buckets a kept article of a semantic project matched, one row per bucket.
// is_primary = the best one (highest similarity to an example); sim = that similarity.
export const articleBucket = pgTable(
  'article_bucket',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    gkgRecordId: text('gkg_record_id').notNull(),
    bucketId: uuid('bucket_id')
      .notNull()
      .references(() => projectBucket.id, { onDelete: 'cascade' }),
    sim: real('sim').notNull(),
    keywordHit: boolean('keyword_hit').notNull(),
    primary: boolean('is_primary').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.gkgRecordId, t.bucketId] }),
    index('article_bucket_bucket_idx').on(t.bucketId),
  ],
);
