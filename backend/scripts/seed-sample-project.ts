/**
 * Creates the "Strait of Hormuz" sample project through the same service the API uses
 * (ProjectsService.createAndLaunch), then keeps the real worker running in this process so the
 * whole chain can be watched without any manual step:
 *
 *   backfill GDELT -> classify -> embed -> attach to stories -> baseline fit -> detection -> alerts
 *
 * Needs: Postgres with pgvector (migrated), the embed service (python-scripts/sampler, port 8002),
 * internet for GDELT. DISCORD_WEBHOOK_URL in .env is used for the project's alerts and the test message.
 *
 *   npm run seed:sample                       # create (or reuse) the project and keep running
 *   npm run seed:sample -- --fresh            # delete an earlier sample first
 *   npm run seed:sample -- --stop-after=backfill   # exit once the backfill replay is done
 *   npm run seed:sample -- --create-only      # create, send the Discord test, exit; the running
 *                                             # backend's worker picks it up (use this on the VPS)
 *   env: SAMPLE_BACKFILL_DAYS (default 2), SAMPLE_ORG_ID (default: first workspace, or a new one),
 *        SAMPLE_NAME (default "Strait of Hormuz (sample)"; a different name makes a separate project,
 *        e.g. SAMPLE_NAME="Strait of Hormuz (15d)" SAMPLE_BACKFILL_DAYS=15 ... -- --create-only)
 */
import '../src/env';
const createOnly = process.argv.includes('--create-only');
// this process IS the worker, unless --create-only leaves the work to the running backend
process.env.FETCH_ENABLED = createOnly ? '0' : '1';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { parse } from 'yaml';
import { pool } from '../src/db/client';
import { FetchService } from '../src/pipeline/fetch/fetch.service';
import { sendDiscord, webhookFor } from '../src/pipeline/bursts/discord';
import { ProjectsModule } from '../src/projects/projects.module';
import { ProjectsService } from '../src/projects/projects.service';

const NAME = process.env.SAMPLE_NAME || 'Strait of Hormuz (sample)';
const arg = (k: string) =>
  process.argv.find((a) => a === `--${k}` || a.startsWith(`--${k}=`));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The sample's config: one zone, plus the shipping signal buckets from config/markets.yaml. */
export function sampleConfig() {
  const dir = process.env.SOURCE_CONFIG_DIR ?? join(__dirname, '../config');
  const markets = parse(
    readFileSync(join(dir, 'markets.yaml'), 'utf8'),
  ) as Record<string, unknown>;
  const base = parse(readFileSync(join(dir, 'zones.yaml'), 'utf8')) as Record<
    string,
    unknown
  >;
  const zones = {
    coord_location_types: base.coord_location_types,
    coord_exclude_places: base.coord_exclude_places,
    coord_exclude_adm1: base.coord_exclude_adm1,
    // GDELT uses FIPS country codes: IR Iran, AE/TC United Arab Emirates (as in config/zones.yaml),
    // MU Oman.
    prefilter_country_codes: ['IR', 'AE', 'TC', 'MU'],
    zone_groups: { hormuz: ['hormuz_core'] },
    zones: {
      hormuz_core: {
        circle: { lat: 26.57, lon: 56.25, radius_km: 150 },
        names: [
          'Strait of Hormuz',
          'Hormuz',
          'Bandar Abbas',
          'Fujairah',
          'Khor Fakkan',
          'Musandam',
        ],
        feature_ids: [],
      },
    },
  };
  return {
    zones,
    markets: { buckets: (markets as { buckets: object }).buckets },
  };
}

async function orgId(): Promise<string> {
  if (process.env.SAMPLE_ORG_ID) return process.env.SAMPLE_ORG_ID;
  const o = await pool.query<{ id: string }>(
    `SELECT id FROM organization ORDER BY created_at LIMIT 1`,
  );
  if (o.rows[0]) return o.rows[0].id;
  await pool.query(
    `INSERT INTO organization (id, name, slug, created_at) VALUES ('sample-org', 'Sample workspace', 'sample', now())`,
  );
  return 'sample-org';
}

async function status(projectId: string) {
  const q = async (sql: string) =>
    (await pool.query(sql, [projectId])).rows[0] as Record<string, string>;
  const ing = await q(
    `SELECT count(*) FILTER (WHERE status = 'ok') ok, count(*) FILTER (WHERE status = 'missing') missing,
            count(*) FILTER (WHERE status = 'error') error FROM ingest_log WHERE project_id = $1`,
  );
  const art = await q(
    `SELECT count(*) articles, count(story_id) attached, count(embedding) embedded FROM article WHERE project_id = $1`,
  );
  const st = await q(
    `SELECT count(*) stories FROM stories WHERE project_id = $1`,
  );
  const b = await q(
    `SELECT count(*) fitted, max(last_slice_ts)::text last_slice FROM project_baselines WHERE project_id = $1`,
  );
  const d = await q(
    `SELECT count(*) detections FROM detections WHERE project_id = $1`,
  );
  const a = await q(
    `SELECT count(*) alerts FROM burst_alert WHERE project_id = $1`,
  );
  return { ...ing, ...art, ...st, ...b, ...d, ...a };
}

async function main() {
  const org = await orgId();
  if (arg('fresh'))
    await pool.query(
      `DELETE FROM project WHERE organization_id = $1 AND name = $2`,
      [org, NAME],
    );

  const app = await NestFactory.createApplicationContext(ProjectsModule, {
    logger: ['log', 'warn', 'error'],
  });
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM project WHERE organization_id = $1 AND name = $2 AND archived_at IS NULL`,
    [org, NAME],
  );
  let projectId = existing.rows[0]?.id;
  if (projectId) {
    console.log(
      `Reusing sample project ${projectId} (use --fresh to start over).`,
    );
    // The worker only wakes on its 15-min timer or a create: no new project here, so nudge it.
    app.get(FetchService).kick();
  } else {
    const { zones, markets } = sampleConfig();
    const p = await app.get(ProjectsService).createAndLaunch(org, null, {
      name: NAME,
      description: 'Sample project: shipping news around the Strait of Hormuz.',
      backfillDays: Number(process.env.SAMPLE_BACKFILL_DAYS ?? 2),
      zones,
      markets,
      discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL ?? null,
    });
    projectId = p.id;
    console.log(
      `Created and launched sample project ${projectId} in workspace ${org}.`,
    );
  }

  const hook = webhookFor(process.env.DISCORD_WEBHOOK_URL);
  if (hook) {
    const r = await sendDiscord(hook, {
      content: 'MarketAtlas test: sample project connected',
    });
    console.log(
      `Discord test message: ${r.ok ? 'sent' : `failed (${r.error ?? r.status})`}`,
    );
  } else
    console.log(
      'DISCORD_WEBHOOK_URL is not set: no Discord messages will be sent.',
    );

  if (createOnly) {
    await app.close();
    await pool.end();
    console.log(
      `done. project ${projectId}: the running backend's worker starts it within 15 min.`,
    );
    return;
  }

  const stopAfterBackfill = arg('stop-after=backfill');
  let stop = false;
  process.on('SIGINT', () => (stop = true));
  process.on('SIGTERM', () => (stop = true));
  while (!stop) {
    const s = await status(projectId);
    console.log(`[status] ${JSON.stringify(s)}`);
    if (stopAfterBackfill && Number(s.fitted) > 0) break;
    await sleep(30_000);
  }
  await app.close();
  await pool.end();
  console.log(`done. project ${projectId}`);
}

if (require.main === module)
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
