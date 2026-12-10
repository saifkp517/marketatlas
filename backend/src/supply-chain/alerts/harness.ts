/**
 * End-to-end check of the alert pipeline on mock clusters, and optionally on real LNG stories.
 *
 *   (DB runs need DATABASE_URL: set -a; . ./.env; set +a)
 *   npx ts-node src/supply-chain/alerts/harness.ts              mocks, stub LLM (no cost)
 *   npx ts-node src/supply-chain/alerts/harness.ts --llm        mocks, real Haiku via claude -p
 *   npx ts-node src/supply-chain/alerts/harness.ts --real 10    + the 10 biggest LNG stories (10–30 articles)
 *   npx ts-node src/supply-chain/alerts/harness.ts --story <uuid>
 *
 * Exits non-zero if a mock's expected outcome fails.
 */
import assert from 'node:assert/strict';
import { pool } from '../../db/client';
import type { ClaudeCall, ClaudeReply } from '../../llm/claude-cli';
import { LNG_METADATA_CONFIG } from '../lng-themes';
import { GRAPHS } from '../registry';
import { chainOf, loadClusters, runCluster, type Outcome } from './pipeline';
import type { Cluster, ClusterArticle } from './types';

const args = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const value = (f: string) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};

const stubLlm = (c: ClaudeCall): Promise<ClaudeReply> => {
  const first = c.prompt.split('\n').find((l) => /^1\. /.test(l)) ?? '';
  return Promise.resolve({
    model: 'stub',
    text: JSON.stringify({
      title: first.replace(/^1\. /, '').replace(/ \(.*\)$/, ''),
      what: 'Stub summary of the sampled headlines.',
    }),
  });
};

let n = 0;
const art = (
  title: string,
  hoursAgo: number,
  themes: string[],
  extra: Partial<ClusterArticle> = {},
): ClusterArticle => ({
  id: `mock-${++n}`,
  title,
  url: `https://example.com/${title.toLowerCase().replace(/\W+/g, '-')}`,
  source: 'example.com',
  ts: new Date(Date.UTC(2026, 11, 10, 12) - hoursAgo * 3600e3),
  themes,
  orgs: [],
  locations: [],
  ...extra,
});

const SEIZE = ['MARITIME_INCIDENT', 'SEIZE', 'MILITARY'];
const MOCKS: {
  cluster: Cluster;
  expect: 'alert' | 'dropped';
  seeds?: string[];
  because?: RegExp;
}[] = [
  {
    expect: 'alert',
    seeds: ['hormuz'],
    cluster: {
      id: 'mock-hormuz-seizure',
      label: 'Valid: tanker seized in the Strait of Hormuz',
      articles: [
        art('Iran seizes tanker in Strait of Hormuz', 5, SEIZE),
        art('Iran seizes tanker in Strait of Hormuz - Reuters', 5, SEIZE), // same headline, other outlet
        art('Iran seizes tanker in Strait of Hormuz', 4, SEIZE, {
          duplicateOf: 'mock-1',
        }), // syndicated copy
        art('Navy says tanker boarded near Hormuz, crew detained', 3, SEIZE),
        art('Shipping insurers react after Hormuz tanker seizure', 2, [
          'MARITIME',
          'SEIZE',
        ]),
        art('Oil tanker held by Iranian forces in the Gulf', 1, SEIZE),
      ],
    },
  },
  {
    expect: 'alert',
    seeds: ['zeebrugge'],
    cluster: {
      id: 'mock-zeebrugge-outage',
      label: 'Valid: power outage at the Zeebrugge LNG terminal',
      articles: [
        art('Power outage halts send-out at Zeebrugge LNG terminal', 6, [
          'ENV_NATURALGAS',
          'POWER_OUTAGE',
        ]),
        art(
          'Fluxys reports outage at Zeebrugge',
          5,
          ['ENV_NATURALGAS', 'POWER_OUTAGE'],
          { orgs: ['Fluxys'] },
        ),
        art('Belgian gas terminal restarts after outage', 2, [
          'ENV_NATURALGAS',
        ]),
      ],
    },
  },
  {
    expect: 'dropped',
    because: /not LNG/,
    cluster: {
      id: 'mock-false-positive',
      label: 'False positive: "Hormuz" is a restaurant',
      articles: [
        art('Hormuz restaurant wins best Persian food award in Toronto', 8, [
          'FOOD_SECURITY',
          'TAX_ETHNICITY',
        ]),
        art('Toronto diners queue at Hormuz Grill after award', 7, [
          'TAX_ETHNICITY',
        ]),
      ],
    },
  },
  {
    expect: 'dropped',
    because: /only an operator/,
    cluster: {
      id: 'mock-market-wrap',
      label: 'False positive: ASX market wrap lists Woodside and Origin',
      articles: [
        art(
          'Australian Market Slips Slightly Lower',
          6,
          ['ECON_STOCKMARKET', 'ENV_OIL'],
          {
            orgs: ['Woodside Energy', 'Origin Energy', 'BHP Group'],
          },
        ),
        art(
          'Australian Market Modestly Higher',
          30,
          ['ECON_STOCKMARKET', 'ENV_OIL'],
          {
            orgs: ['Woodside Energy', 'Origin Energy'],
          },
        ),
      ],
    },
  },
  {
    expect: 'dropped',
    because: /plant\/terminal only in GDELT/,
    cluster: {
      id: 'mock-geotag-only',
      label: 'False positive: climate-policy story geotagged Karratha',
      articles: [
        art(
          "Gas project's future comes to a boil amid climate fears",
          4,
          ['ENV_NATURALGAS', 'ENV_CLIMATECHANGE'],
          {
            locations: [
              {
                name: 'Karratha, Western Australia, Australia',
                cc: 'AS',
                type: 4,
                lat: -20.74,
                lon: 116.85,
              },
            ],
          },
        ),
      ],
    },
  },
  {
    expect: 'dropped',
    because: /names no node/,
    cluster: {
      id: 'mock-lng-off-graph',
      label: 'About LNG, but no graph node: Asian spot prices',
      articles: [
        art('Asian LNG spot prices climb on cold weather', 9, [
          'ENV_NATURALGAS',
          'FUELPRICES',
        ]),
        art('LNG prices in Asia hit two-month high', 8, [
          'ENV_NATURALGAS',
          'ECON_OILPRICE',
        ]),
      ],
    },
  },
];

function show(o: Outcome, label?: string) {
  const head = `── ${label ?? o.cluster} [${o.sample.clusterSize} articles, ${o.sample.articles.length} sampled]`;
  console.log(head);
  for (const a of o.sample.articles) console.log(`   · ${a.title}`);
  if (o.status === 'dropped') return console.log(`   ✗ dropped: ${o.reason}\n`);
  console.log(
    `   ✓ seeds: ${o.seeds.map((s) => `${s.id} (${s.evidence.map((e) => e.how).join(', ')})`).join('; ')}`,
  );
  console.log(
    `     upstream ${o.trace.upstream.length} · downstream ${o.trace.downstream.length} · corridors ${o.trace.corridors.length}`,
  );
  console.log(o.alert.text.replace(/^/gm, '     │ ') + '\n');
}

async function main() {
  const chain = chainOf(GRAPHS.lng, LNG_METADATA_CONFIG);
  const llm = flag('--llm') ? undefined : stubLlm;
  let failed = 0;

  console.log(`MOCK CLUSTERS (${llm ? 'stub LLM' : 'claude -p'})\n`);
  for (const m of MOCKS) {
    const o = await runCluster(chain, m.cluster, llm);
    show(o, m.cluster.label);
    try {
      assert.equal(o.status, m.expect, `${m.cluster.id}: expected ${m.expect}`);
      if (o.status === 'alert' && m.seeds)
        assert.deepEqual(
          o.seeds.map((s) => s.id).sort(),
          [...m.seeds].sort(),
          `${m.cluster.id}: seeds`,
        );
      if (o.status === 'dropped' && m.because)
        assert.match(o.reason, m.because, `${m.cluster.id}: reason`);
      if (o.status === 'alert') {
        assert.ok(
          o.sample.articles.length >= 2 && o.sample.articles.length <= 3,
          'sample is 2–3',
        );
        assert.ok(
          !o.sample.articles.some((a) => a.duplicateOf),
          'no syndicated copies sampled',
        );
        assert.ok(
          o.trace.upstream.length + o.trace.downstream.length > 0,
          'trace is not empty',
        );
      }
    } catch (e) {
      failed++;
      console.error(`   FAIL ${(e as Error).message}\n`);
    }
  }

  const storyId = value('--story');
  const real = Number(value('--real') ?? 0);
  if (storyId || real) {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT p.id FROM project p JOIN project_config c ON c.project_id = p.id
        WHERE p.organization_id IS NULL AND c.metadata IS NOT NULL LIMIT 1`,
    );
    if (!rows[0]) throw new Error('no supply-chain project in this DB');
    const clusters = await loadClusters(
      pool,
      rows[0].id,
      storyId
        ? { storyIds: [storyId] }
        : { limit: real, minSize: 10, maxSize: 30 },
    );
    console.log(`REAL LNG STORIES (${clusters.length})\n`);
    let alerts = 0;
    for (const c of clusters) {
      const o = await runCluster(chain, c, llm);
      if (o.status === 'alert') alerts++;
      show(o);
    }
    console.log(`${alerts}/${clusters.length} real stories became alerts`);
    await pool.end();
  }

  console.log(
    failed ? `\n${failed} mock check(s) FAILED` : '\nall mock checks passed',
  );
  process.exit(failed ? 1 : 0);
}

void main();
