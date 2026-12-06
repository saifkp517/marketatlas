// Watches: the early (Bluesky) alert lane. A watch follows a hand-picked set of accounts and
// alerts only when several independent accounts confirm the same event (src/watch/engine.ts).
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { organization, user } from './auth-schema';
import { project } from './schema';

const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

export const watch = pgTable(
  'watch',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => project.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    // Plain-English event the LLM match check tests clusters against.
    condition: text('condition').notNull(),
    keywords: text('keywords').array().default([]).notNull(),
    examples: text('examples').array().default([]).notNull(),
    negatives: text('negatives').array().default([]).notNull(),
    minAccounts: integer('min_accounts').default(3).notNull(),
    windowMinutes: integer('window_minutes').default(60).notNull(),
    // Prefilter: cosine to the closest example must reach this.
    threshold: real('threshold').default(0.6).notNull(),
    discordWebhook: text('discord_webhook'),
    status: text('status')
      .$type<'active' | 'paused'>()
      .default('active')
      .notNull(),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [index('watch_org_idx').on(t.organizationId)],
);

/** Embedded examples (kind 'example') and negatives (kind 'negative') of a watch. */
export const watchExample = pgTable(
  'watch_example',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    watchId: uuid('watch_id')
      .notNull()
      .references(() => watch.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'example' | 'negative'>().notNull(),
    text: text('text').notNull(),
    embedding: vector('embedding', { dimensions: 384 }).notNull(),
  },
  (t) => [index('watch_example_watch_idx').on(t.watchId)],
);

export const watchAccount = pgTable(
  'watch_account',
  {
    watchId: uuid('watch_id')
      .notNull()
      .references(() => watch.id, { onDelete: 'cascade' }),
    did: text('did').notNull(),
    handle: text('handle').notNull(),
    reason: text('reason'),
    followers: integer('followers'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('watch_account_uq').on(t.watchId, t.did)],
);

export const watchPost = pgTable(
  'watch_post',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    watchId: uuid('watch_id')
      .notNull()
      .references(() => watch.id, { onDelete: 'cascade' }),
    did: text('did').notNull(),
    handle: text('handle'),
    uri: text('uri').notNull(),
    text: text('text').notNull(),
    // Post time (record.createdAt), not insert time.
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    score: real('score'),
    clusterId: uuid('cluster_id'),
    // Near-identical text to an earlier post by another account: still counts, but flagged.
    copyOf: uuid('copy_of'),
    embedding: vector('embedding', { dimensions: 384 }),
  },
  (t) => [
    uniqueIndex('watch_post_uq').on(t.watchId, t.uri),
    index('watch_post_watch_time_idx').on(t.watchId, t.createdAt),
  ],
);

/** Clusters of matching posts inside a watch. alerted_at set once = never alerted twice. */
export const watchCluster = pgTable(
  'watch_cluster',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    watchId: uuid('watch_id')
      .notNull()
      .references(() => watch.id, { onDelete: 'cascade' }),
    centroid: vector('centroid', { dimensions: 384 }).notNull(),
    size: integer('size').default(1).notNull(),
    firstAt: timestamp('first_at', { withTimezone: true }).notNull(),
    lastAt: timestamp('last_at', { withTimezone: true }).notNull(),
    // Last LLM match check; with the size at that time, so a check reruns only on growth.
    checkedSize: integer('checked_size'),
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
  },
  (t) => [index('watch_cluster_watch_idx').on(t.watchId, t.lastAt)],
);

export const watchAlert = pgTable(
  'watch_alert',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    watchId: uuid('watch_id')
      .notNull()
      .references(() => watch.id, { onDelete: 'cascade' }),
    clusterId: uuid('cluster_id').notNull(),
    level: text('level').$type<'early'>().default('early').notNull(),
    summary: text('summary').notNull(),
    evidence: jsonb('evidence')
      .$type<{ handle: string; uri: string; text: string }[]>()
      .notNull(),
    llmReason: text('llm_reason'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('watch_alert_cluster_uq').on(t.clusterId)],
);

/** Jetstream resume point: one row, time_us of the last event seen. */
export const watchCursor = pgTable('watch_cursor', {
  id: text('id').primaryKey(),
  timeUs: bigint('time_us', { mode: 'number' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});
