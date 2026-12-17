// MarketAtlas app tables. Business rules: docs/DB_REQUIREMENTS.md, screens: docs/FEATURES.md.
// Projects and supply chains were removed from the code; their tables stay here so drizzle-kit does
// not drop them. In use: auditEvent, notification, waitlistSignup, chatSession, chatMessage, mcpToken.
// Better Auth tables (user, organization, member, ...) live in ./auth-schema.ts (generated).
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  type AnyPgColumn,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { organization, user } from './auth-schema';

const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).defaultNow().notNull();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull();
// "Who did it". Kept as null if the user account is deleted, so history survives.
const byUser = (name: string) =>
  text(name).references(() => user.id, { onDelete: 'set null' });

// ---------- Enums ----------
export const reportStatus = pgEnum('report_status', [
  'queued',
  'running',
  'done',
  'failed',
]);
export const channelType = pgEnum('channel_type', [
  'discord',
  'telegram',
  'slack',
  'email',
]);
export const ruleTarget = pgEnum('rule_target', [
  'zones',
  'themes',
  'project_themes',
]);
export const spikeScope = pgEnum('spike_scope', ['zone', 'theme', 'market']);
export const deliveryStatus = pgEnum('delivery_status', ['sent', 'failed']);
export const ingestStatus = pgEnum('ingest_status', ['ok', 'missing', 'error']);
// merged: absorbed by the nightly merge. The row stays (ids are permanent); see stories.merged_into.
export const storyStatus = pgEnum('story_status', [
  'active',
  'dormant',
  'merged',
]);

// ---------- 3. Projects ----------
export const project = pgTable(
  'project',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Null = a supply chain: shared with every signed-in user, owned by no org (projects/visibility.ts).
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    description: text('description'),
    // Archive instead of delete: hidden from the list, reports and spikes kept.
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    // GDELT ingest: how many days back to keep filled, and a user pause switch.
    backfillDays: integer('backfill_days').default(7).notNull(),
    fetchPaused: boolean('fetch_paused').default(false).notNull(),
    // Burst alerts are posted here as Discord embeds. Null: fall back to env DISCORD_WEBHOOK_URL.
    discordWebhookUrl: text('discord_webhook_url'),
    // Null = draft: the editor autosaves to `draft`, nothing is fetched until launch.
    launchedAt: timestamp('launched_at', { withTimezone: true }),
    draft: jsonb('draft'),
    // Creation steps after save (projects/project-domain-step.ts): { domain: { state, error, ... } }.
    setup: jsonb('setup'),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('project_org_idx').on(t.organizationId)],
);

// ---------- 4. Project config (append-only versions) ----------
// Current config = highest version for the project.
export const projectConfig = pgTable(
  'project_config',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    // Same shape as backend/config/zones.yaml and markets.yaml, validated by buildRules.
    zones: jsonb('zones').notNull(),
    markets: jsonb('markets').notNull(),
    // Set = metadata project (pipeline/metadata/filter.ts MetadataConfig): GDELT themes +
    // locations/entities decide what is kept, ahead of semantic buckets and zones/markets.
    metadata: jsonb('metadata'),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('project_config_version_uq').on(t.projectId, t.version)],
);

// ---------- 6. Reports ----------
export const report = pgTable(
  'report',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // The config version used. Versions are never deleted while a report uses them.
    configId: uuid('config_id')
      .notNull()
      .references(() => projectConfig.id, { onDelete: 'restrict' }),
    requestedBy: byUser('requested_by'),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    status: reportStatus('status').default('queued').notNull(),
    error: text('error'),
    outputPath: text('output_path'), // report.md location, set when done
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('report_project_idx').on(t.projectId, t.createdAt),
    index('report_status_idx').on(t.status),
    check('report_range_chk', sql`${t.startDate} <= ${t.endDate}`),
  ],
);

// ---------- 5. Sharing (view-only link to one report) ----------
export const shareLink = pgTable(
  'share_link',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reportId: uuid('report_id')
      .notNull()
      .references(() => report.id, { onDelete: 'cascade' }),
    // SHA-256 of the random token; the raw token is only shown once, in the URL.
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    maxUses: integer('max_uses'),
    useCount: integer('use_count').default(0).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    index('share_link_report_idx').on(t.reportId),
    check(
      'share_link_max_uses_chk',
      sql`${t.maxUses} IS NULL OR ${t.maxUses} > 0`,
    ),
  ],
);

// ---------- 7. Alerts ----------
export const alertChannel = pgTable(
  'alert_channel',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    type: channelType('type').notNull(),
    name: text('name').notNull(),
    // Webhook URL / bot token / email address, encrypted by the app before saving.
    secretEncrypted: text('secret_encrypted').notNull(),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('alert_channel_org_idx').on(t.organizationId)],
);

export const alertRule = pgTable(
  'alert_rule',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    target: ruleTarget('target').notNull(),
    // Used when target = 'zones' / 'themes'. 'project_themes' reads the project config.
    zones: text('zones')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    themes: text('themes')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    zThreshold: real('z_threshold').default(3).notNull(),
    minStories: integer('min_stories').default(5).notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('alert_rule_project_idx').on(t.projectId),
    check('alert_rule_min_stories_chk', sql`${t.minStories} >= 1`),
  ],
);

// Rule -> channels ("Send to" checkboxes). Many-to-many.
export const ruleChannel = pgTable(
  'rule_channel',
  {
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => alertRule.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => alertChannel.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.ruleId, t.channelId] }),
    index('rule_channel_channel_idx').on(t.channelId),
  ],
);

// ---------- 8. Spikes ----------
export const spike = pgTable(
  'spike',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Project kept directly so history stays readable even if the rule is deleted.
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    ruleId: uuid('rule_id').references(() => alertRule.id, {
      onDelete: 'set null',
    }),
    day: date('day').notNull(),
    scope: spikeScope('scope').notNull(),
    scopeKey: text('scope_key').notNull(), // zone id, theme code or market bucket
    storyCount: integer('story_count').notNull(),
    baselineMean: real('baseline_mean').notNull(),
    baselineStd: real('baseline_std').notNull(),
    baselineDays: integer('baseline_days').notNull(),
    z: real('z').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('spike_project_day_idx').on(t.projectId, t.day),
    // A rule catches the same thing on the same day only once.
    uniqueIndex('spike_rule_day_scope_uq').on(
      t.ruleId,
      t.day,
      t.scope,
      t.scopeKey,
    ),
  ],
);

// ---------- 9. Alert delivery ----------
export const alertDelivery = pgTable(
  'alert_delivery',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spikeId: uuid('spike_id')
      .notNull()
      .references(() => spike.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => alertChannel.id, { onDelete: 'cascade' }),
    status: deliveryStatus('status').notNull(),
    error: text('error'),
    attempts: integer('attempts').default(1).notNull(),
    attemptedAt: timestamp('attempted_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    // Never send the same spike twice to the same channel.
    uniqueIndex('alert_delivery_spike_channel_uq').on(t.spikeId, t.channelId),
    index('alert_delivery_channel_idx').on(t.channelId, t.status),
  ],
);

// ---------- 10. Ingest (per project) ----------
// "Did project X process GDELT file Y". Each project backfills and fetches with its own config.
export const ingestLog = pgTable(
  'ingest_log',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // GDELT 15-minute file stamp, e.g. 20261114001500.
    fileStamp: text('file_stamp').notNull(),
    fileTime: timestamp('file_time', { withTimezone: true }).notNull(),
    status: ingestStatus('status').notNull(),
    attempts: integer('attempts').default(1).notNull(),
    rowCount: integer('row_count'),
    // Compressed bytes downloaded from GDELT for this slice (GKG + Mentions + Events).
    bytes: bigint('bytes', { mode: 'number' }),
    error: text('error'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.fileStamp] }),
    index('ingest_log_project_time_idx').on(t.projectId, t.fileTime),
  ],
);

// A story is a persistent group of articles about one event, inside one project.
// Each kept article is attached to the best matching active story, or starts a new one.
// Attach rules and thresholds: src/pipeline/stories/config.ts.
export const stories = pgTable(
  'stories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // Unit-length, time-decayed mean of the member embeddings (all-MiniLM-L6-v2, 384-dim):
    // recent articles count more. centroid_weight is the decayed article weight as of
    // centroid_updated_at; article_count below stays a plain count.
    centroid: vector('centroid', { dimensions: 384 }).notNull(),
    // The founding headline's embedding, never updated: what the story was first about.
    // Attach and merge both require closeness to it, so the centroid cannot drift far.
    anchor: vector('anchor', { dimensions: 384 }),
    centroidWeight: doublePrecision('centroid_weight').default(1).notNull(),
    centroidUpdatedAt: timestamp('centroid_updated_at', {
      withTimezone: true,
    }).notNull(),
    articleCount: integer('article_count').default(1).notNull(),
    // Near-identical copies (cosine >= dup threshold) are counted here, not in articleCount.
    dupCount: integer('dup_count').default(0).notNull(),
    outlets: text('outlets').array().notNull(),
    places: text('places').array().notNull(),
    orgs: text('orgs').array().notNull(),
    // Union of member persons and linked GDELT GlobalEventIDs: attach scores rare shared
    // entities (IDF-weighted) and shared events.
    persons: text('persons')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    eventIds: bigint('event_ids', { mode: 'number' })
      .array()
      .default(sql`'{}'::bigint[]`)
      .notNull(),
    firstSeen: timestamp('first_seen', { withTimezone: true }).notNull(),
    lastSeen: timestamp('last_seen', { withTimezone: true }).notNull(),
    status: storyStatus('status').default('active').notNull(),
    // Burst detection state (src/pipeline/bursts): EWMA of this story's own 15-min article
    // counts, and its running CUSUM score.
    sliceEwma: doublePrecision('slice_ewma').default(0).notNull(),
    cusumScore: doublePrecision('cusum_score').default(0).notNull(),
    // Set when the nightly merge absorbs this story into another. The row is never deleted, so
    // saved summaries and links keep pointing at something real; follow merged_into to the survivor.
    mergedInto: uuid('merged_into').references((): AnyPgColumn => stories.id),
    mergedAt: timestamp('merged_at', { withTimezone: true }),
    // Filled later by the summary job (not part of attach).
    summary: text('summary'),
    summaryAt: timestamp('summary_at', { withTimezone: true }),
    summaryArticleCount: integer('summary_article_count'),
    createdAt: createdAt(),
  },
  (t) => [
    index('stories_project_status_seen_idx').on(
      t.projectId,
      t.status,
      t.lastSeen,
    ),
    index('stories_centroid_hnsw_idx').using(
      'hnsw',
      t.centroid.op('vector_cosine_ops'),
    ),
  ],
);

// A GDELT article a project's config kept. Raw GDELT fields only; places and
// themes are kept so clusters can be labelled later without AI.
/** One place an article mentions, as GDELT geocoded it. */
export interface ArticleLocation {
  name: string;
  cc: string;
  type: number;
  lat: number;
  lon: number;
}

export const article = pgTable(
  'article',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    gkgRecordId: text('gkg_record_id').notNull(),
    fileStamp: text('file_stamp').notNull(),
    ts: timestamp('ts', { withTimezone: true }),
    source: text('source').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    countries: text('countries').array().notNull(), // FIPS codes, e.g. IR, SA
    places: text('places').array().notNull(), // location names
    // GKG V2Locations with coordinates: [{name, cc, type, lat, lon}]. type 1 = country,
    // 2/5 = state or region, 3/4 = city or landmark. Null on rows saved before this column.
    locations: jsonb('locations').$type<ArticleLocation[]>(),
    themes: text('themes').array().notNull(), // GKG theme codes
    orgs: text('orgs').array().notNull(),
    // Rows kept before these columns existed stay null; new rows always fill them.
    persons: text('persons').array(), // GKG V2Persons names
    tone: doublePrecision('tone'), // first value of GKG V2Tone (overall tone)
    // Title embedding, computed once per kept row. Null until the embedder has seen it.
    embedding: vector('embedding', { dimensions: 384 }),
    storyId: uuid('story_id').references(() => stories.id, {
      onDelete: 'set null',
    }),
    // Dedup (stories/dedup.ts): set once the headline was compared with the project's recent
    // headlines. duplicate_of = the original's gkg_record_id when it is a near copy (cosine >=
    // dedupThreshold); copies are never labeled and inherit the original's label and story.
    dedupedAt: timestamp('deduped_at', { withTimezone: true }),
    duplicateOf: text('duplicate_of'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.gkgRecordId] }),
    index('article_duplicate_of_idx').on(t.projectId, t.duplicateOf),
    index('article_project_ts_idx').on(t.projectId, t.ts),
    index('article_countries_idx').using('gin', t.countries),
    index('article_story_idx').on(t.storyId),
    index('article_project_stamp_idx').on(t.projectId, t.fileStamp),
  ],
);

// ---------- GDELT events ----------
// Raw event rows behind the articles. Nothing here is read by the pipeline.

// A GDELT 2.0 event (Events/export file) that at least one kept article mentions.
// Linked to articles through article_event, which is keyed by Mentions rows, not by SOURCEURL.
export const gdeltEvent = pgTable(
  'gdelt_event',
  {
    globalEventId: bigint('global_event_id', { mode: 'number' }).primaryKey(),
    eventDate: date('event_date', { mode: 'string' }),
    actor1Name: text('actor1_name'),
    actor1Country: text('actor1_country'),
    actor1Type: text('actor1_type'), // Actor1Type1Code
    actor2Name: text('actor2_name'),
    actor2Country: text('actor2_country'),
    actor2Type: text('actor2_type'), // Actor2Type1Code
    eventCode: text('event_code'), // CAMEO, text so "043" keeps its zero
    eventBaseCode: text('event_base_code'),
    eventRootCode: text('event_root_code'),
    quadClass: integer('quad_class'),
    goldstein: doublePrecision('goldstein'),
    numMentions: integer('num_mentions'),
    numSources: integer('num_sources'),
    numArticles: integer('num_articles'),
    avgTone: doublePrecision('avg_tone'),
    actionGeoName: text('action_geo_name'),
    actionGeoCountry: text('action_geo_country'),
    actionGeoLat: doublePrecision('action_geo_lat'),
    actionGeoLon: doublePrecision('action_geo_lon'),
    createdAt: createdAt(),
  },
  (t) => [index('gdelt_event_root_idx').on(t.eventRootCode)],
);

// kept article <-> GDELT event, from the Mentions file (MentionIdentifier == article.url).
// article_id is the article's gkg_record_id (the article primary key is project + gkg_record_id).
// No FK to gdelt_event: the link is stored even while the event row is still missing
// (see gdelt_event_pending). No longer filled: projects read the corpus, which has no Mentions/Events.
export const articleEvent = pgTable(
  'article_event',
  {
    projectId: uuid('project_id').notNull(),
    articleId: text('article_id').notNull(),
    globalEventId: bigint('global_event_id', { mode: 'number' }).notNull(),
    confidence: integer('confidence'), // Mentions.Confidence, 10..100, highest seen
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.articleId],
      foreignColumns: [article.projectId, article.gkgRecordId],
    }).onDelete('cascade'),
    uniqueIndex('article_event_uq').on(
      t.projectId,
      t.articleId,
      t.globalEventId,
    ),
    index('article_event_event_idx').on(t.globalEventId),
  ],
);

// Events a kept article mentions whose row was not in that slice's Events file. Filled when a
// later-processed Events file has them; dropped after 72 hours.
export const gdeltEventPending = pgTable(
  'gdelt_event_pending',
  {
    globalEventId: bigint('global_event_id', { mode: 'number' }).primaryKey(),
    // The slice whose Events file holds the row: Mentions.EventTimeDate (when GDELT first
    // recorded the event). Only that slice's file is searched for it. Null = search every file.
    eventStamp: text('event_stamp'),
    createdAt: createdAt(),
  },
  (t) => [
    index('gdelt_event_pending_stamp_idx').on(t.eventStamp),
    index('gdelt_event_pending_created_idx').on(t.createdAt),
  ],
);

// An hourly picture of a project's active stories, taken at hour boundaries of SLICE time
// (so a backfill replay writes the same history live would). Kept 30 days.
export const storySnapshot = pgTable(
  'story_snapshot',
  {
    storyId: uuid('story_id')
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    takenAt: timestamp('taken_at', { withTimezone: true }).notNull(),
    articleCount: integer('article_count').notNull(),
    dupCount: integer('dup_count').notNull(),
    outletCount: integer('outlet_count').notNull(),
    status: storyStatus('status').notNull(),
    rankScore: doublePrecision('rank_score').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.storyId, t.takenAt] }),
    index('story_snapshot_project_taken_idx').on(t.projectId, t.takenAt),
  ],
);

// Articles the relevance filter dropped at stages 2-4 (weak-location, roundup, topic); stage 1
// is not recorded. A capped sample per slice and stage. Kept 30 days.
export const droppedArticle = pgTable(
  'dropped_article',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    gkgRecordId: text('gkg_record_id').notNull(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    stage: text('stage').notNull(), // weak-location | roundup | topic
    sliceTs: timestamp('slice_ts', { withTimezone: true }).notNull(),
    droppedAt: timestamp('dropped_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.gkgRecordId] }),
    index('dropped_article_slice_idx').on(t.sliceTs),
  ],
);

// ---------- Bursts ----------
// Seasonal baseline of articles per 15-min slice, one row per project:
// expected = level * hour_factors[hour] * weekday_factors[weekday] (UTC). Refit nightly.
// The same row keeps the project's CUSUM score and the last slice the detectors have seen.
export const projectBaselines = pgTable('project_baselines', {
  projectId: uuid('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  mode: text('mode').notNull(), // flat | hour | hour_weekday
  level: doublePrecision('level').notNull(),
  hourFactors: jsonb('hour_factors').$type<number[]>().notNull(), // 24
  weekdayFactors: jsonb('weekday_factors').$type<number[] | null>(), // 7, Sunday first
  daysOfData: doublePrecision('days_of_data').notNull(),
  slicesUsed: integer('slices_used').notNull(),
  fittedAt: timestamp('fitted_at', { withTimezone: true }).notNull(),
  cusumScore: doublePrecision('cusum_score').default(0).notNull(),
  lastSliceTs: timestamp('last_slice_ts', { withTimezone: true }),
});

// One row per detector hit. Detectors only write here; alerts are built from these.
export const detections = pgTable(
  'detections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    storyId: uuid('story_id').references(() => stories.id, {
      onDelete: 'cascade',
    }),
    kind: text('kind').notNull(), // spike (Poisson, last 60 min) | building (CUSUM, one slice)
    sliceTs: timestamp('slice_ts', { withTimezone: true }).notNull(),
    observed: doublePrecision('observed').notNull(),
    expected: doublePrecision('expected').notNull(),
    luckChance: doublePrecision('luck_chance'),
    cusumScore: doublePrecision('cusum_score'),
    // What alert delivery decided (bursts/alerts.ts): fired = part of a saved burst_alert
    // (alert_id), suppressed = a gate dropped it, and `reason` says which. Null until decided.
    outcome: text('outcome'), // fired | suppressed
    reason: text('reason'), // not_top_ranked | not_incident | unlabeled | spike_cooldown | already_alerted
    alertId: uuid('alert_id').references((): AnyPgColumn => burstAlert.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [index('detections_project_slice_idx').on(t.projectId, t.sliceTs)],
);

// The merged, delivered form of detections: one per scope (project or story) per slice.
// The unique index makes delivery idempotent.
export const burstAlert = pgTable(
  'burst_alert',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    storyId: uuid('story_id').references(() => stories.id, {
      onDelete: 'cascade',
    }),
    sliceTs: timestamp('slice_ts', { withTimezone: true }).notNull(),
    kinds: text('kinds').array().notNull(),
    detectionIds: uuid('detection_ids').array().notNull(),
    facts: jsonb('facts').$type<Record<string, unknown>>().notNull(),
    discordStatus: text('discord_status'), // sent | failed | skipped (no webhook)
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('burst_alert_scope_slice_uq').on(
      t.projectId,
      sql`coalesce(${t.storyId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.sliceTs,
    ),
  ],
);

/**
 * Supply-chain alert (supply-chain/alerts/): a story that passed the bouncer, its seed nodes,
 * the traced graph path and the facts-only alert. One per story: the first time it qualifies.
 */
export const supplyChainAlert = pgTable(
  'supply_chain_alert',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // The story it came from. Set null when chain articles/stories expire (retention.ts):
    // events are kept forever and carry their own sample, trace and summary in `payload`.
    storyId: uuid('story_id').references(() => stories.id, {
      onDelete: 'set null',
    }),
    // Median article time of the story when it was alerted: the event time.
    eventAt: timestamp('event_at', { withTimezone: true }),
    articleCount: integer('article_count').notNull(),
    seedNodes: text('seed_nodes').array().notNull(),
    title: text('title').notNull(),
    // What the sampled headlines report happened (LLM, facts only): the alert as shown.
    summary: text('summary').notNull(),
    // { sample, seeds, trace, alert } as the pipeline returned them.
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    model: text('model'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('supply_chain_alert_story_uq').on(t.projectId, t.storyId),
    index('supply_chain_alert_project_idx').on(t.projectId, t.createdAt),
  ],
);

/** One detector hit of a day as alert_day lists it (bursts/history.ts). */
export interface AlertDayEntry {
  /** The saved burst_alert, when the hit fired. */
  id: string | null;
  sliceTs: string;
  storyId: string | null;
  outcome: 'fired' | 'suppressed';
  /** Why a suppressed hit was dropped (see detections.reason). */
  reason: string | null;
  /** Detector kinds of the hits with this outcome. */
  kinds: string[];
  /** Every detector hit behind the entry, with its own outcome. */
  detections: {
    id: string;
    kind: string;
    outcome: string;
    reason: string | null;
  }[];
}

// What alerting did on each UTC day of a project: every alert fired and every would-be alert
// that a gate suppressed, with the reason. One row per project per day, written by the nightly
// job; insert only (a trigger in the migration refuses UPDATE).
export const alertDay = pgTable(
  'alert_day',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    asOf: timestamp('as_of', { withTimezone: true }).notNull(),
    alerts: jsonb('alerts').$type<AlertDayEntry[]>().notNull(),
    fired: integer('fired').notNull(),
    suppressed: integer('suppressed').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.day] })],
);

/** One term of a story's score as story_rank_day saved it (stories/sampler.ts TermValue). */
export interface SnapshotTerm {
  raw: number;
  scaled: number;
  norm: number;
  weighted: number;
}

/** Labels of a story on a day (stories/sampler.ts StoryLabels). */
export interface SnapshotLabels {
  coverage: string;
  momentum: string;
  momentumMultiple: number | null;
  focus: string;
  freshness: string;
}

// The ranking of a project's stories on one UTC day, saved at the end of that day: one row per story that had a
// headline by the end of the day. scope 'all' ranks every story; scope 'incidents' ranks only the
// incident stories (filtered before scoring, so its terms, score and rank differ). story_id is
// the story the cluster was on that day (its root: stories merged by the end of the day are
// folded in, listed in merged_ids), article_ids its member headlines. Written by
// stories/rank-day.ts; insert only (a trigger in the migration refuses UPDATE), like alert_day.
export const storyRankDay = pgTable(
  'story_rank_day',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    scope: text('scope').notNull(), // all | incidents
    storyId: uuid('story_id')
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    asOf: timestamp('as_of', { withTimezone: true }).notNull(),
    mergedIds: uuid('merged_ids')
      .array()
      .default(sql`'{}'::uuid[]`)
      .notNull(),
    articleIds: text('article_ids')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    headlines: integer('headlines').notNull(),
    outlets: integer('outlets').notNull(),
    recent: integer('recent').notNull(),
    previous: integer('previous').notNull(),
    coherence: doublePrecision('coherence').notNull(),
    medianAgeHours: doublePrecision('median_age_hours').notNull(),
    velocity: doublePrecision('velocity').notNull(),
    incident: boolean('incident').notNull(),
    terms: jsonb('terms')
      .$type<
        Record<'sources' | 'size' | 'velocity' | 'coherence', SnapshotTerm>
      >()
      .notNull(),
    score: doublePrecision('score').notNull(),
    rank: integer('rank').notNull(),
    // Stories ranked in this scope that day.
    ranked: integer('ranked').notNull(),
    labels: jsonb('labels').$type<SnapshotLabels>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.day, t.scope, t.storyId] }),
    index('story_rank_day_story_idx').on(t.storyId, t.scope, t.day),
  ],
);

// ---------- Audit log ----------
// Who invited, removed or changed roles in a workspace, and when. Also feeds invite rate limits.
export const auditEvent = pgTable(
  'audit_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    actorId: byUser('actor_id'),
    // invite.sent | invite.resent | invite.revoked | invite.role_changed | invite.accepted |
    // invite.declined | member.removed | member.left | member.role_changed | owner.transferred
    action: text('action').notNull(),
    targetEmail: text('target_email'),
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (table) => [
    index('audit_event_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('audit_event_actor_created_idx').on(table.actorId, table.createdAt),
  ],
);

// ---------- Notifications ----------
// Personal, in-app notices (role changed, removed, made owner). Also emailed.
export const notification = pgTable(
  'notification',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // Kept when the workspace is deleted, so "you were removed" still makes sense.
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').notNull(), // member.role_changed | member.removed | owner.transferred
    title: text('title').notNull(),
    body: text('body'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index('notification_user_created_idx').on(table.userId, table.createdAt),
  ],
);

// ---------- Waitlist (public landing page) ----------
// One row per email. Onboarding answers are optional and filled in step by step after signup.
export const waitlistRole = pgEnum('waitlist_role', [
  'analyst',
  'journalist',
  'researcher',
  'other',
]);

export const waitlistSignup = pgTable('waitlist_signup', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(), // stored lowercased
  // SHA-256 of the token handed back on signup; the page needs it to save onboarding answers.
  tokenHash: text('token_hash').notNull(),
  name: text('name'),
  role: waitlistRole('role'),
  roleOther: text('role_other'),
  // News areas they follow (see WAITLIST_INTERESTS in the waitlist controller).
  interests: text('interests').array(),
  // Free text: what they'd want from the product.
  note: text('note'),
  // Set when the welcome email is claimed for sending; never sent twice.
  welcomeSentAt: timestamp('welcome_sent_at', { withTimezone: true }),
  unsubscribedAt: timestamp('unsubscribed_at', { withTimezone: true }),
  // 1 joined, 2 role, 3 name, 4 interests (done).
  onboardingStepReached: integer('onboarding_step_reached')
    .default(1)
    .notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------- Incident classification ----------
// Incidents vs commentary per headline and per story. Labels and corrections are append-only.

export const storyLabelKind = pgEnum('story_label_kind', [
  'incident',
  'commentary',
]);
export const storyLabelReason = pgEnum('story_label_reason', [
  'physical_attack',
  'seizure_detention',
  'official_action',
  'outage_breach',
  'launch_deal',
  'result_outcome',
  'market_reaction',
  'opinion_analysis',
  'feature',
  'preview_speculation',
  'other',
]);
export const storyLabelSource = pgEnum('story_label_source', [
  'model',
  'second_check',
  'human',
]);

// A project's own short definition of "incident" vs "commentary". Append-only versions;
// current = highest version. A project without one is not classified.
export const projectDomain = pgTable(
  'project_domain',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    // Short name, e.g. geopolitics, tech.
    domain: text('domain').notNull(),
    incidentDef: text('incident_def').notNull(),
    commentaryDef: text('commentary_def').notNull(),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('project_domain_version_uq').on(t.projectId, t.version)],
);

// Story-level labels: human overrides only (corrections). The model labels headlines
// (article_label); story_label_current (a view) derives the story label from them unless a
// human story label exists.
export const storyLabel = pgTable(
  'story_label',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    storyId: uuid('story_id')
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    label: storyLabelKind('label').notNull(),
    reason: storyLabelReason('reason').notNull(),
    confidence: doublePrecision('confidence'),
    source: storyLabelSource('source').notNull(),
    // Classifier implementation and the exact model id it called (never "latest").
    classifier: text('classifier').notNull(),
    modelVersion: text('model_version'),
    domainVersion: integer('domain_version'),
    // Story size when labeled: a story is relabeled after material growth.
    articleCount: integer('article_count'),
    // sha256 of the classifier input, to tell "same input, new model" from "new input".
    inputHash: text('input_hash'),
    correctionId: uuid('correction_id'),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    index('story_label_story_idx').on(t.storyId, t.createdAt),
    index('story_label_project_idx').on(t.projectId, t.createdAt),
  ],
);

// User corrections, append-only. Applied by writing story_label (human) rows.
export const correction = pgTable(
  'correction',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // not_incident | is_incident | merge | wrong_actor | wrong_place
    kind: text('kind').notNull(),
    storyIds: uuid('story_ids').array().notNull(),
    payload: jsonb('payload'),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
  },
  (t) => [index('correction_project_idx').on(t.projectId, t.createdAt)],
);

// Every label given to a headline (article). The model labels each article once, never again
// on merge or growth; corrections append human rows. Current: article_label_current (a view).
export const articleLabel = pgTable(
  'article_label',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    gkgRecordId: text('gkg_record_id').notNull(),
    label: storyLabelKind('label').notNull(),
    reason: storyLabelReason('reason').notNull(),
    confidence: doublePrecision('confidence'),
    source: storyLabelSource('source').notNull(),
    classifier: text('classifier').notNull(),
    modelVersion: text('model_version'),
    domainVersion: integer('domain_version'),
    inputHash: text('input_hash'),
    correctionId: uuid('correction_id'),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.gkgRecordId],
      foreignColumns: [article.projectId, article.gkgRecordId],
    }).onDelete('cascade'),
    index('article_label_article_idx').on(
      t.projectId,
      t.gkgRecordId,
      t.createdAt,
    ),
  ],
);

// One row per headline sent to the incident/commentary classifier (Jev in prod, the claude CLI
// in dev): what it was shown, what it answered, or why it failed. Read by the admin app only.
export const classifierDecision = pgTable(
  'classifier_decision',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // The article labeled with this answer; repeats of the same headline reuse it.
    gkgRecordId: text('gkg_record_id').notNull(),
    articles: integer('articles').notNull(),
    classifier: text('classifier').notNull(),
    modelVersion: text('model_version'),
    // The model the provider says served the reply (OpenRouter's body.model).
    servedModel: text('served_model'),
    domainVersion: integer('domain_version'),
    headline: text('headline').notNull(),
    // The user message the model was shown (describe() in labels/jev.ts).
    prompt: text('prompt').notNull(),
    label: storyLabelKind('label'),
    reason: storyLabelReason('reason'),
    confidence: doublePrecision('confidence'),
    // The model's reply as returned; for a batch call, that item's answer.
    reply: text('reply'),
    error: text('error'),
    // Time of the call that answered it; a batch call's time is shared by its items.
    latencyMs: integer('latency_ms'),
    createdAt: createdAt(),
  },
  (t) => [
    index('classifier_decision_created_idx').on(t.createdAt),
    index('classifier_decision_project_idx').on(t.projectId, t.createdAt),
  ],
);

// ---------- Daily brief ----------

/** One numbered headline an [n] marker stands for. */
export interface Source {
  n: number;
  storyId: string;
  url: string;
  title: string;
  date: string;
}

// The daily brief of a project: code builds the skeleton (the top ranked incident stories, their
// numbers, their numbered headlines), Haiku writes one or two sentences per story citing [n].
// Append-only (a trigger in the migration refuses UPDATE); a regenerated brief is a new row.
export const brief = pgTable(
  'brief',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    // The brief as plain text with the model's [n] markers.
    text: text('text').notNull(),
    // The same with every [n] replaced by the headline link, as markdown (Discord, export).
    rendered: text('rendered').notNull(),
    // Structured form for the page: per story its headline, labels, numbers line and sentences.
    sections: jsonb('sections')
      .$type<
        {
          storyId: string;
          title: string;
          labels: SnapshotLabels;
          numbers: string;
          sentences: string;
        }[]
      >()
      .notNull(),
    sources: jsonb('sources').$type<Source[]>().notNull(),
    model: text('model').notNull(),
    numbersOk: boolean('numbers_ok').notNull(),
    linksOk: boolean('links_ok').notNull(),
    problems: text('problems').array().notNull(),
    // Model calls made (1, or 2 after a failed check) and their summed token usage.
    attempts: integer('attempts').notNull(),
    usage: jsonb('usage').$type<Record<string, number>>(),
    createdAt: createdAt(),
  },
  (t) => [index('brief_project_day_idx').on(t.projectId, t.day, t.createdAt)],
);

// The opening message of a project's chat (pipeline/agent/opening.ts): the latest brief in plain
// words, a line on why it matters to the user, and 3 suggested questions. One row per project,
// rewritten after pipeline passes so the project page shows it at once.
export const projectOpening = pgTable('project_opening', {
  projectId: uuid('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  day: date('day').notNull(),
  summary: text('summary').notNull(),
  why: text('why').notNull(),
  questions: text('questions').array().notNull(),
  stories: jsonb('stories').$type<{ storyId: string; title: string; headlines: number }[]>().notNull(),
  sources: jsonb('sources').$type<Source[]>().notNull(),
  ok: boolean('ok').notNull(),
  problems: text('problems').array().notNull(),
  model: text('model').notNull(),
  createdAt: createdAt(),
});

// ---------- Agent chat log ----------
// One row per chat turn with an LLM agent (research, project setup): who asked, what was said,
// what MarketAtlas handed the model (every tool call and its result), tokens and timing.
export const agentLog = pgTable(
  'agent_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // 'research' | 'setup'
    agent: text('agent').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    projectId: uuid('project_id').references(() => project.id, {
      onDelete: 'set null',
    }),
    // The user's message and the agent's reply.
    input: text('input').notNull(),
    output: text('output'),
    // Earlier turns sent along as context.
    history: jsonb('history'),
    // Every model step: tool calls with arguments and the results MarketAtlas returned.
    trace: jsonb('trace'),
    // Extra per-agent data: research sources, the setup draft after the turn, ready flag.
    extra: jsonb('extra'),
    model: text('model'),
    modelCalls: integer('model_calls'),
    // Summed token counts: input, output, cacheRead, cacheCreate.
    usage: jsonb('usage').$type<Record<string, number>>(),
    durationMs: integer('duration_ms').notNull(),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [
    index('agent_log_org_idx').on(t.organizationId, t.createdAt),
    index('agent_log_project_idx').on(t.projectId, t.createdAt),
  ],
);

// ---------- Conversational agent ----------

// A conversation with the agent about one project. `registry` is the session's citation
// registry (agent/citations.ts, serialised): [n] in any message of the session keeps meaning
// the same headline, across turns and research jobs.
export const chatSession = pgTable(
  'chat_session',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // The project the chat is looking at (switchProject moves it); null: none picked yet.
    projectId: uuid('project_id').references(() => project.id, {
      onDelete: 'set null',
    }),
    title: text('title'),
    registry: jsonb('registry')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    index('chat_session_org_idx').on(
      t.organizationId,
      t.createdBy,
      t.updatedAt,
    ),
    index('chat_session_project_idx').on(t.projectId, t.createdBy, t.updatedAt),
  ],
);

// The messages of a session, in order (seq). Assistant messages carry what the turn did: its
// tool calls, the citation check (null when the reply was conversation and nothing was checked),
// the headlines it cites, the model and its cost.
export const chatMessage = pgTable(
  'chat_message',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => chatSession.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    role: text('role').notNull(), // user | assistant
    text: text('text').notNull(),
    rendered: text('rendered'),
    sources: jsonb('sources').$type<Source[]>(),
    trace: jsonb('trace').$type<Record<string, unknown>[]>(),
    check: jsonb('check').$type<Record<string, unknown>>(),
    model: text('model'),
    usage: jsonb('usage').$type<Record<string, number>>(),
    costUsd: doublePrecision('cost_usd'),
    // Wall time of the turn (message in -> reply saved) and CLI runs (2 = the citation check sent it back).
    latencyMs: integer('latency_ms'),
    attempts: integer('attempts'),
    // The steward's rule areas for the turn (agent/rules: insights, creation, alerts).
    areas: text('areas').array(),
    /** Charts shown inline with an assistant reply (agent/capabilities.ts ChartSpec). */
    charts: jsonb('charts').$type<Record<string, unknown>[]>(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('chat_message_session_seq_idx').on(t.sessionId, t.seq),
    check('chat_message_role_check', sql`${t.role} IN ('user', 'assistant')`),
  ],
);

// One answered message of a visitor without an account (agent/guest-chat.controller.ts): what was
// asked and what was answered, to see how the product is used. No IP or identity; not expired.
export const guestTurn = pgTable(
  'guest_turn',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    question: text('question').notNull(),
    reply: text('reply').notNull(),
    /** The headlines the reply cites. */
    sources: jsonb('sources').$type<Source[]>(),
    model: text('model'),
    costUsd: doublePrecision('cost_usd'),
    latencyMs: integer('latency_ms'),
    createdAt: createdAt(),
  },
  (t) => [index('guest_turn_created_at_idx').on(t.createdAt)],
);

// Heavy research the front agent hands to a stronger model in the background, so the
// conversation never waits on it. queued -> running -> done | failed | cancelled. The report is
// citation-checked like any evidence answer; delivered_at is set once the front agent has told
// the user it is in.
export const researchJob = pgTable(
  'research_job',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => chatSession.id, { onDelete: 'cascade' }),
    // The project a research job reads (null for project jobs, which are workspace-wide).
    projectId: uuid('project_id').references(() => project.id, {
      onDelete: 'set null',
    }),
    // plan_watcher: a watcher plan from the brief in `question` (result: plan, progress while running).
    // research, project (from before): a report on `question`; a draft project config from `spec`
    // (name, region, topics, backfill days); `result` holds the draft's project id.
    kind: text('kind').notNull().default('research'),
    question: text('question').notNull(),
    spec: jsonb('spec').$type<Record<string, unknown>>(),
    result: jsonb('result').$type<Record<string, unknown>>(),
    status: text('status').notNull().default('queued'),
    model: text('model').notNull(),
    text: text('text'),
    rendered: text('rendered'),
    sources: jsonb('sources').$type<Source[]>(),
    trace: jsonb('trace').$type<Record<string, unknown>[]>(),
    check: jsonb('check').$type<Record<string, unknown>>(),
    usage: jsonb('usage').$type<Record<string, number>>(),
    costUsd: doublePrecision('cost_usd'),
    error: text('error'),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (t) => [
    index('research_job_session_idx').on(t.sessionId, t.createdAt),
    check('research_job_kind_check', sql`${t.kind} IN ('research', 'project', 'plan_watcher')`),
    check(
      'research_job_status_check',
      sql`${t.status} IN ('queued', 'running', 'done', 'failed', 'cancelled')`,
    ),
  ],
);

// Personal access tokens for external MCP clients (Claude Desktop, Claude Code, Cursor...): one
// user's read-only door into one project's data tools (agent/mcp-access.ts). Only the SHA-256 of
// the token is stored; the plaintext is shown once, when it is created. token_prefix is the first
// characters, so the owner can tell their tokens apart. A token opens either one project (project_id)
// or the whole workspace (organization_id: the workspace MCP gateway, which can also write).
export const mcpToken = pgTable(
  'mcp_token',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').references(() => project.id, {
      onDelete: 'cascade',
    }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(),
    tokenPrefix: text('token_prefix').notNull(),
    createdAt: createdAt(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('mcp_token_hash_idx').on(t.tokenHash),
    index('mcp_token_project_user_idx').on(t.projectId, t.userId, t.createdAt),
    index('mcp_token_org_user_idx').on(t.organizationId, t.userId, t.createdAt),
    check(
      'mcp_token_scope_chk',
      sql`(${t.projectId} IS NULL) <> (${t.organizationId} IS NULL)`,
    ),
  ],
);

// A link to one read-only view of a project: the Story Observatory as of a moment, one story as
// of a moment, a chat conversation, or a research report. The view's parameters are frozen at
// creation (params). Private links open only for members of the project's workspace; public ones
// for anyone with the token. The token is kept (not hashed) so members can copy the link again;
// revoking keeps the row, so a token is never reissued. (share_link above is the older report link.)
export const viewShare = pgTable(
  'view_share',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    token: text('token').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    params: jsonb('params')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    visibility: text('visibility').notNull().default('private'),
    createdBy: byUser('created_by'),
    createdAt: createdAt(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('view_share_token_idx').on(t.token),
    index('view_share_target_idx').on(t.projectId, t.targetType, t.targetId),
  ],
);
