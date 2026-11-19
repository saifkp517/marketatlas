// MarketAtlas app tables. Business rules: docs/DB_REQUIREMENTS.md, screens: docs/FEATURES.md.
// Better Auth tables (user, organization, member, ...) live in ./auth-schema.ts (generated).
import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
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
} from 'drizzle-orm/pg-core';
import { organization, user } from './auth-schema';

const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull();
// "Who did it". Kept as null if the user account is deleted, so history survives.
const byUser = (name: string) => text(name).references(() => user.id, { onDelete: 'set null' });

// ---------- Enums ----------
export const reportStatus = pgEnum('report_status', ['queued', 'running', 'done', 'failed']);
export const channelType = pgEnum('channel_type', ['discord', 'telegram', 'slack', 'email']);
export const ruleTarget = pgEnum('rule_target', ['zones', 'themes', 'project_themes']);
export const spikeScope = pgEnum('spike_scope', ['zone', 'theme', 'market']);
export const deliveryStatus = pgEnum('delivery_status', ['sent', 'failed']);
export const ingestStatus = pgEnum('ingest_status', ['ok', 'missing', 'error']);

// ---------- 3. Projects ----------
export const project = pgTable(
  'project',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    // Archive instead of delete: hidden from the list, reports and spikes kept.
    archivedAt: timestamp('archived_at', { withTimezone: true }),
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
    // Same shape as source/config/zones.yaml and markets.yaml, validated by buildRules.
    zones: jsonb('zones').notNull(),
    markets: jsonb('markets').notNull(),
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
    check('share_link_max_uses_chk', sql`${t.maxUses} IS NULL OR ${t.maxUses} > 0`),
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
    zones: text('zones').array().default(sql`'{}'::text[]`).notNull(),
    themes: text('themes').array().default(sql`'{}'::text[]`).notNull(),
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
  (t) => [primaryKey({ columns: [t.ruleId, t.channelId] }), index('rule_channel_channel_idx').on(t.channelId)],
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
    ruleId: uuid('rule_id').references(() => alertRule.id, { onDelete: 'set null' }),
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
    uniqueIndex('spike_rule_day_scope_uq').on(t.ruleId, t.day, t.scope, t.scopeKey),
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
    attemptedAt: timestamp('attempted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Never send the same spike twice to the same channel.
    uniqueIndex('alert_delivery_spike_channel_uq').on(t.spikeId, t.channelId),
    index('alert_delivery_channel_idx').on(t.channelId, t.status),
  ],
);

// ---------- 10. Ingest (system-wide) ----------
export const ingestLog = pgTable(
  'ingest_log',
  {
    // GDELT 15-minute file stamp, e.g. 20261114001500.
    fileStamp: text('file_stamp').primaryKey(),
    fileTime: timestamp('file_time', { withTimezone: true }).notNull(),
    status: ingestStatus('status').notNull(),
    attempts: integer('attempts').default(1).notNull(),
    rowCount: integer('row_count'),
    error: text('error'),
    updatedAt: updatedAt(),
  },
  (t) => [index('ingest_log_time_idx').on(t.fileTime), index('ingest_log_status_idx').on(t.status)],
);

// ---------- Relations (for Drizzle's query API) ----------
export const projectRelations = relations(project, ({ one, many }) => ({
  organization: one(organization, { fields: [project.organizationId], references: [organization.id] }),
  creator: one(user, { fields: [project.createdBy], references: [user.id] }),
  configs: many(projectConfig),
  reports: many(report),
  rules: many(alertRule),
  spikes: many(spike),
}));

export const projectConfigRelations = relations(projectConfig, ({ one, many }) => ({
  project: one(project, { fields: [projectConfig.projectId], references: [project.id] }),
  creator: one(user, { fields: [projectConfig.createdBy], references: [user.id] }),
  reports: many(report),
}));

export const reportRelations = relations(report, ({ one, many }) => ({
  project: one(project, { fields: [report.projectId], references: [project.id] }),
  config: one(projectConfig, { fields: [report.configId], references: [projectConfig.id] }),
  requester: one(user, { fields: [report.requestedBy], references: [user.id] }),
  shareLinks: many(shareLink),
}));

export const shareLinkRelations = relations(shareLink, ({ one }) => ({
  report: one(report, { fields: [shareLink.reportId], references: [report.id] }),
  creator: one(user, { fields: [shareLink.createdBy], references: [user.id] }),
}));

export const alertChannelRelations = relations(alertChannel, ({ one, many }) => ({
  organization: one(organization, { fields: [alertChannel.organizationId], references: [organization.id] }),
  rules: many(ruleChannel),
  deliveries: many(alertDelivery),
}));

export const alertRuleRelations = relations(alertRule, ({ one, many }) => ({
  project: one(project, { fields: [alertRule.projectId], references: [project.id] }),
  channels: many(ruleChannel),
  spikes: many(spike),
}));

export const ruleChannelRelations = relations(ruleChannel, ({ one }) => ({
  rule: one(alertRule, { fields: [ruleChannel.ruleId], references: [alertRule.id] }),
  channel: one(alertChannel, { fields: [ruleChannel.channelId], references: [alertChannel.id] }),
}));

export const spikeRelations = relations(spike, ({ one, many }) => ({
  project: one(project, { fields: [spike.projectId], references: [project.id] }),
  rule: one(alertRule, { fields: [spike.ruleId], references: [alertRule.id] }),
  deliveries: many(alertDelivery),
}));

export const alertDeliveryRelations = relations(alertDelivery, ({ one }) => ({
  spike: one(spike, { fields: [alertDelivery.spikeId], references: [spike.id] }),
  channel: one(alertChannel, { fields: [alertDelivery.channelId], references: [alertChannel.id] }),
}));
