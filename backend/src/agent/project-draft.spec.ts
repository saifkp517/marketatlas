/**
 * New projects through the agent: the spec check, the drafted config (fake model), the draft
 * saved unlaunched, and the launch gate (only after the user saw the summary in an earlier turn).
 * The SQL part needs TEST_DATABASE_URL (see test-db.ts).
 */
import type { AgentRunner, AgentTurn } from '../llm/claude-agent';
import type { ClaudeCall } from '../llm/claude-cli';
import { createTestDb, sqlDescribe } from '../pipeline/test-db';
import { Kitchen } from './kitchen';
import { checkSpec, draftConfig } from './project-draft';
import { listJobs, SessionRegistries } from './sessions';
import { Steward } from './steward';

const CONFIG = {
  zones: {
    zone_groups: { redsea: ['bab_el_mandeb'] },
    zones: { bab_el_mandeb: { names: ['Bab el-Mandeb', 'Aden'], circle: { lat: 12.6, lon: 43.3, radius_km: 150 }, feature_ids: [] } },
    prefilter_country_codes: ['YM', 'DJ'],
    coord_location_types: [3, 4],
  },
  markets: { buckets: { risk: { orgs: ['Houthi'], themes: ['MARITIME'], keywords: ['attack', 'missile'] } } },
};

const fakeLlm = (replies: string[]) => {
  const calls: ClaudeCall[] = [];
  return {
    calls,
    llm: async (c: ClaudeCall) => {
      calls.push(c);
      return { text: replies[calls.length - 1], model: c.model, usage: { output: 1 } };
    },
  };
};

const SPEC = { name: 'Red Sea', region: 'Bab el-Mandeb and the southern Red Sea', topics: 'Houthi attacks on shipping', backfillDays: 5 };

describe('checkSpec', () => {
  it('needs where, what and how many days, and keeps days in range', () => {
    expect(checkSpec(SPEC)).toMatchObject(SPEC);
    expect(() => checkSpec({ ...SPEC, backfillDays: undefined })).toThrow(/ask the user how many days/);
    expect(() => checkSpec({ ...SPEC, backfillDays: 0 })).toThrow(/whole number from 1/);
    expect(() => checkSpec({ ...SPEC, region: ' ' })).toThrow(/region is required/);
  });
});

describe('draftConfig', () => {
  it('returns a config the classifier accepts, sending an invalid one back once', async () => {
    const bad = { ...CONFIG, zones: { ...CONFIG.zones, zone_groups: {} } };
    const f = fakeLlm([JSON.stringify(bad), 'Here: ' + JSON.stringify(CONFIG)]);
    const { config } = await draftConfig(SPEC, null, { llm: f.llm });
    expect(config).toEqual(CONFIG);
    expect(f.calls[1].prompt).toMatch(/It is invalid: zone bab_el_mandeb is not in any zone_group/);
  });

  it('gives up after the second invalid reply', async () => {
    await expect(draftConfig(SPEC, null, { llm: fakeLlm(['nope', 'still nope']).llm })).rejects.toThrow(/invalid/);
  });
});

sqlDescribe('project drafts through the steward (SQL)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let projectId: string;
  beforeAll(async () => {
    db = await createTestDb('projdraft');
    projectId = await db.project();
  });
  afterAll(() => db.close());

  it('drafts unlaunched, shows the summary, and launches only on a later yes', async () => {
    let draftId = '';
    let launchedEarly = '';
    const runner: AgentRunner = {
      async runTurn(t: AgentTurn) {
        return { text: await script(t), model: t.model, usage: {} };
      },
    };
    const script = async (t: AgentTurn): Promise<string> => {
      {
        const call = async (n: string, a: unknown = {}) => (await t.tools.call(n, a)).text;
        if (t.prompt.endsWith('watch the red sea')) {
          return (await call('proposeProject', SPEC)) && 'Drafting it now.';
        }
        if (t.prompt.endsWith('how is it going?')) {
          const s = await call('getResearch', { id: (await listJobs(db.pool, sid))[0].id });
          draftId = s.match(/id ([0-9a-f-]{36})/)![1];
          launchedEarly = await call('launchProject', { projectId: draftId }); // same turn: refused
          return s.split('\n\n')[0] + '\nLaunch it?';
        }
        return await call('launchProject', { projectId: draftId });
      }
    };
    const tools = { pool: db.pool, projectId, embedder: {} as any };
    const regs = new SessionRegistries(db.pool);
    const launched: string[] = [];
    const kitchen = new Kitchen(db.pool, tools, regs, {
      runner,
      llm: fakeLlm([JSON.stringify(CONFIG)]).llm,
      datasetInfo: 't',
      onLaunched: (id) => launched.push(id),
      draftDomain: async () => null,
    });
    const steward = new Steward(db.pool, tools, regs, kitchen, { runner, datasetInfo: 't' });
    const sid = (await steward.newSession()).id;

    await steward.send(sid, 'watch the red sea');
    await kitchen.idle();
    const [job] = await listJobs(db.pool, sid);
    expect(job).toMatchObject({ kind: 'project', status: 'done' });

    const shown = await steward.send(sid, 'how is it going?');
    expect(shown.text).toMatch(/DRAFT PROJECT "Red Sea"[\s\S]*Backfill on launch: 5 days/);
    expect(launchedEarly).toMatch(/show the user the draft summary first/);
    const before = (await db.pool.query(`SELECT launched_at, draft FROM project WHERE id = $1`, [draftId])).rows[0];
    expect(before.launched_at).toBeNull();
    expect(before.draft.backfillDays).toBe(5);

    const yes = await steward.send(sid, 'yes launch it');
    expect(yes.text).toMatch(/launched: fetching 5 days/);
    const after = (await db.pool.query(`SELECT launched_at, backfill_days FROM project WHERE id = $1`, [draftId])).rows[0];
    expect(after.launched_at).not.toBeNull();
    expect(after.backfill_days).toBe(5);
    const cfg = (await db.pool.query(`SELECT version, zones FROM project_config WHERE project_id = $1`, [draftId])).rows;
    expect(cfg).toMatchObject([{ version: 1, zones: CONFIG.zones }]);
    expect(launched).toEqual([draftId]);

    // a second launch, or a project not drafted here, is refused
    await expect(kitchen.launch(sid, draftId)).rejects.toThrow(/already launched/);
    await expect(kitchen.launch(sid, projectId)).rejects.toThrow(/not drafted in this conversation/);
  });
});
