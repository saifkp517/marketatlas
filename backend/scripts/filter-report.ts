/**
 * READ-ONLY report: what the relevance filter (stages 2-4) would drop from a project's stored
 * articles. Deletes and updates nothing, and does not start the fetch worker (it never loads
 * FetchService or Nest, only the database and the pure filter code).
 *
 *   npx ts-node --transpile-only scripts/filter-report.ts [projectId]
 *
 * Default project: 51368b45-4a64-4308-a75d-ef4f421a4c48. Uses the project's latest saved config,
 * so a stage switched off there is shown as off.
 *
 * APPROXIMATION: stored articles keep title, url, countries, places (location names), themes and
 * orgs, but NOT the GDELT location points (lat/lon/type) or FeatureIDs. Stage 2 therefore only
 * sees place-name evidence (a zone's non-country name in a stored place or the title) and cannot
 * see "a point inside a zone circle". It reports the drop count as an upper bound and splits it:
 *   certain   no stored place is more specific than a country, so no in-zone point can have existed
 *   uncertain a non-country place is stored (a city, a region), which may have been an in-zone point
 * Stages 3 and 4 are exact (title, url, themes, orgs are stored). Stage 1 is not re-run.
 */
import '../src/env';
import { desc, eq, lt, and } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/client';
import { buildRules } from '../src/pipeline/classify/classify';
import type {
  GkgRecord,
  MarketsConfig,
  ZonesConfig,
} from '../src/pipeline/classify/classify';
import { normName } from '../src/pipeline/filters/countries';
import {
  hasSignal,
  hasSpecificLocation,
  isRoundup,
} from '../src/pipeline/filters/filters';

const DEFAULT_PROJECT = '51368b45-4a64-4308-a75d-ef4f421a4c48';
const BATCH = 2000;
const EXAMPLES = 15;

const clip = (s: string, n = 90) =>
  s.length > n ? s.slice(0, n - 1) + '…' : s;

async function main() {
  const projectId = process.argv[2] ?? DEFAULT_PROJECT;
  const a = schema.article;

  const [cfg] = await db
    .select()
    .from(schema.projectConfig)
    .where(eq(schema.projectConfig.projectId, projectId))
    .orderBy(desc(schema.projectConfig.version))
    .limit(1);
  if (!cfg) throw new Error(`no config found for project ${projectId}`);
  const rules = buildRules(
    cfg.zones as ZonesConfig,
    cfg.markets as MarketsConfig,
  );
  const f = rules.filters;

  const certain: string[] = [];
  const uncertain: string[] = [];
  const roundup: string[] = [];
  const topic: string[] = [];
  let total = 0,
    nCertain = 0,
    nUncertain = 0,
    nRoundup = 0,
    nTopic = 0;

  const onlyCountries = (places: string[]) =>
    places.every((p) => rules.countryNames.has(normName(p.split(',')[0])));

  let before: string | null = null;
  for (;;) {
    const rows = await db
      .select({
        id: a.gkgRecordId,
        title: a.title,
        url: a.url,
        places: a.places,
        themes: a.themes,
        orgs: a.orgs,
      })
      .from(a)
      .where(
        before
          ? and(eq(a.projectId, projectId), lt(a.gkgRecordId, before))
          : eq(a.projectId, projectId),
      )
      .orderBy(desc(a.gkgRecordId))
      .limit(BATCH);
    if (!rows.length) break;
    before = rows[rows.length - 1].id;

    for (const r of rows) {
      total++;
      const rec = {
        title: r.title,
        url: r.url,
        themes: new Set(r.themes),
        orgs: r.orgs,
        locations: r.places.map((name) => ({
          type: 0, // unknown: no point is stored
          name,
          cc: '',
          adm1: '',
          lat: null,
          lon: null,
          feature_id: '',
        })),
      } as unknown as GkgRecord;

      if (
        f.weakLocation.enabled &&
        !hasSpecificLocation(rec, rules.zones, rules)
      ) {
        if (onlyCountries(r.places)) {
          nCertain++;
          if (certain.length < EXAMPLES) certain.push(r.title);
        } else {
          nUncertain++;
          if (uncertain.length < EXAMPLES) uncertain.push(r.title);
        }
        continue;
      }
      if (isRoundup(r.title, rules)) {
        nRoundup++;
        if (roundup.length < EXAMPLES) roundup.push(r.title);
        continue;
      }
      if (f.topic.enabled && !hasSignal(rec, rules)) {
        nTopic++;
        if (topic.length < EXAMPLES) topic.push(r.title);
      }
    }
  }

  const out: string[] = [];
  const list = (xs: string[], mark = '') =>
    xs.forEach((t) => out.push(`  ${mark}${clip(t)}`));
  const off = (on: boolean) => (on ? '' : ' (stage is OFF in this project)');
  const nWeak = nCertain + nUncertain;
  const nDrop = nWeak + nRoundup + nTopic;

  out.push(
    `project ${projectId}, config v${cfg.version}, ${total} stored articles (newest examples first; stage 1 not re-run)`,
  );
  out.push(
    `stage 2 weak-location: would drop <= ${nWeak}${off(f.weakLocation.enabled)}`,
  );
  out.push(
    `  APPROXIMATE: stored articles have no GDELT points/FeatureIDs, so only place-name evidence is checked.`,
  );
  out.push(
    `  certain ${nCertain} (no place beyond a country stored), uncertain ${nUncertain} (a city/region is stored; a live in-zone point may have saved it)`,
  );
  list(certain);
  if (uncertain.length) out.push('  -- uncertain:');
  list(uncertain, '? ');
  out.push(`stage 3 roundup: would drop ${nRoundup}${off(f.roundup.enabled)}`);
  list(roundup);
  out.push(`stage 4 topic: would drop ${nTopic}${off(f.topic.enabled)}`);
  list(topic);
  out.push(
    `total: would drop ${nDrop - nUncertain} to ${nDrop} of ${total}, keep ${total - nDrop} to ${total - nDrop + nUncertain}`,
  );
  console.log(out.join('\n'));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
