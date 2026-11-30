/**
 * The shared check, the daily brief, agent answers and the saved-row diff. The model is a fake;
 * the SQL parts need TEST_DATABASE_URL (see test-db.ts).
 */
import type { ClaudeCall } from '../../llm/claude-cli';
import type { Source } from '../../db/schema';
import { makeStory } from '../test-data';
import { createTestDb, sqlDescribe } from '../test-db';
import { ask, parsePick } from './ask';
import { generateBrief, topRows } from './brief';
import { diffRows } from './diff';
import { runReports } from './report';
import {
  checkText,
  generateChecked,
  Llm,
  normalise,
  numberCheck,
  numbersIn,
  sentencesOf,
} from './validate';

const src = (n: number, title: string, date = '2026-11-24'): Source => ({
  n,
  storyId: `s${n}`,
  url: `https://x.com/${n}`,
  title,
  date,
});

const check = (
  text: string,
  sources: Source[],
  rowNumbers: string[] = [],
  dates: string[] = [],
) => checkText({ text, sources, rowNumbers, dates });

describe('numbers', () => {
  it('reads thousands separators and decimals', () => {
    expect(numbersIn('1,200 ships and 2.5 knots, 7 days')).toEqual([
      '1200',
      '2.5',
      '7',
    ]);
    expect(numberCheck('1,200 ships', new Set(['1200']))).toEqual([]);
    expect(numberCheck('5 ships', new Set(['1200']))).toEqual(['5']);
  });
});

describe('checkText', () => {
  const s = [
    src(1, 'Navy seizes tanker, 17 crew freed'),
    src(2, 'Port closed after blast'),
  ];

  it('passes cited sentences whose numbers come from the row, a date or a cited headline', () => {
    const r = check(
      'There were 3 incidents in the last 7 days [1][2]. On 24 November 2026 a tanker was seized and 17 crew freed [1].',
      s,
      ['3', '7'],
      ['2026-11-24'],
    );
    expect(r.problems).toEqual([]);
    expect(r.numbersOk && r.linksOk).toBe(true);
    expect(r.cited).toEqual([1, 2]);
    expect(r.rendered).toContain('[[1]](https://x.com/1)');
  });

  it('flags a sentence without a citation, and a citation that is not a given headline', () => {
    const r = check(
      'A tanker was seized [1]. The port closed. A ship sank [9].',
      s,
    );
    expect(r.linksOk).toBe(false);
    expect(r.problems.join('\n')).toMatch(
      /without a valid \[n\] citation: "The port closed\."/,
    );
    expect(r.problems.join('\n')).toMatch(
      /\[9\] is not one of the numbered headlines/,
    );
    expect(r.numbersOk).toBe(true);
  });

  it('flags a number that is not in the row, a date, or a headline cited in that sentence', () => {
    const r = check('12 tankers were hit [1].', s, ['3']);
    expect(r.numbersOk).toBe(false);
    expect(r.badNumbers).toEqual(['12']);
    // 17 is in headline 1, but this sentence cites headline 2
    const r2 = check('17 crew were freed [2].', s);
    expect(r2.badNumbers).toEqual(['17']);
    expect(check('17 crew were freed [1].', s).numbersOk).toBe(true);
  });

  it('keeps "U.S." in one sentence and moves a citation written after the full stop', () => {
    expect(
      sentencesOf(
        normalise('The U.S. Navy disabled a ship [1]. It was boarded [1].'),
      ),
    ).toEqual(['The U.S. Navy disabled a ship [1].', 'It was boarded [1].']);
    const r = check('A tanker was seized. [1] Another burned. [2]', s);
    expect(r.text).toBe('A tanker was seized [1]. Another burned [2].');
    expect(r.linksOk).toBe(true);
    expect(r.rendered).toBe(
      'A tanker was seized [[1]](https://x.com/1). Another burned [[2]](https://x.com/2).',
    );
    expect(check('Both happened [1, 2].', s).cited).toEqual([1, 2]);
    // a citation with nothing before it is dropped, not counted as a sentence
    expect(check('[1][2] A tanker was seized [1].', s).text).toBe(
      'A tanker was seized [1].',
    );
  });

  it('an empty reply fails both checks', () => {
    const r = check('  ', s);
    expect(r.numbersOk || r.linksOk).toBe(false);
  });
});

const reply = (text: string) => ({
  text,
  model: 'claude-haiku-5-5',
  usage: { input: 10, output: 5, cacheRead: 100, cacheCreate: 0 },
});

describe('generateChecked', () => {
  const s = [src(1, 'Navy seizes tanker')];
  const run = (llm: Llm) =>
    generateChecked(llm, { model: 'm', system: 'sys', prompt: 'p' }, (t) => {
      const c = checkText({ text: t, sources: s, rowNumbers: [], dates: [] });
      return { value: c.text, ...c };
    });

  it('keeps a good first answer', async () => {
    const calls: ClaudeCall[] = [];
    const r = await run(
      (c) => (
        calls.push(c),
        Promise.resolve(reply('A tanker was seized [1].'))
      ),
    );
    expect(r).toMatchObject({
      attempts: 1,
      numbersOk: true,
      linksOk: true,
      problems: [],
    });
    expect(calls).toHaveLength(1);
  });

  it('retries once with the problems, and keeps the second answer', async () => {
    const calls: ClaudeCall[] = [];
    const replies = ['A tanker was seized.', 'A tanker was seized [1].'];
    const r = await run(
      (c) => (calls.push(c), Promise.resolve(reply(replies.shift()!))),
    );
    expect(r.attempts).toBe(2);
    expect(r.linksOk).toBe(true);
    expect(r.usage).toEqual({
      input: 20,
      output: 10,
      cacheRead: 200,
      cacheCreate: 0,
    });
    expect(calls[1].prompt).toContain('A tanker was seized.');
    expect(calls[1].prompt).toContain('without a valid [n] citation');
  });

  it('stores the result flagged when the retry fails too, and never calls a third time', async () => {
    let n = 0;
    const r = await run(
      () => (n++, Promise.resolve(reply('Nothing cited here.'))),
    );
    expect(n).toBe(2);
    expect(r).toMatchObject({ attempts: 2, linksOk: false });
    expect(r.problems.length).toBeGreaterThan(0);
  });
});

describe('parsePick', () => {
  it('takes a valid storyline number and day, and defaults the day to yesterday', () => {
    expect(
      parsePick('{"storyline": 2, "since": "2026-11-20"}', 3, '2026-11-27'),
    ).toEqual({ index: 1, since: '2026-11-20' });
    expect(
      parsePick('{"storyline": 2, "since": null}', 3, '2026-11-27'),
    ).toEqual({ index: 1, since: '2026-11-26' });
    expect(
      parsePick('{"storyline": 9, "since": "2026-11-30"}', 3, '2026-11-27'),
    ).toEqual({ index: null, since: '2026-11-26' });
    expect(parsePick('sorry', 3, '2026-11-27')).toEqual({
      index: null,
      since: '2026-11-26',
    });
    expect(
      parsePick(
        '```json\n{"storyline": 1, "since": "2026-02-31"}\n```',
        3,
        '2026-11-27',
      ),
    ).toEqual({ index: 0, since: '2026-11-26' });
  });
});

/** A model that follows the prompts: cites the first headline listed for each thing it writes. */
function smartLlm(log: ClaudeCall[] = []): Llm {
  return (c) => {
    log.push(c);
    if (c.system.includes('daily news-monitoring brief')) {
      const blocks = c.prompt.split(/\nSTORYLINE \d+: /).slice(1);
      const out = blocks.map(
        (b) => `Incidents were reported ${b.match(/\[\d+\]/)?.[0] ?? ''}.`,
      );
      return Promise.resolve(reply(JSON.stringify(out)));
    }
    return Promise.resolve(
      reply(`An incident was reported ${c.prompt.match(/\[\d+\]/)?.[0]}.`),
    );
  };
}

sqlDescribe('brief, reports and agent answers (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('agent')));
  afterAll(() => db.close());

  const t0 = new Date('2026-11-24T06:00:00Z');
  const at = (h: number) => new Date(t0.getTime() + h * 3_600_000);

  async function line(p: string, title: string) {
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO storyline (project_id, title) VALUES ($1, $2) RETURNING id`,
      [p, title],
    );
    return rows[0].id;
  }
  async function saveRow(
    p: string,
    storyline: string,
    day: string,
    ids: string[],
    o: { n7?: number; trend?: string; fresh?: string[]; rule?: number } = {},
  ) {
    await db.pool.query(
      `INSERT INTO storyline_day (storyline_id, day, project_id, as_of, incident_ids, new_incident_ids, n7, n14, n30,
                                  baseline_weekly, trend, rule_version, model_versions)
       VALUES ($1, $2, $3, $2::date + 1, $4, $5, $6, $6, $6, 1, $7, $8, '{m1}')`,
      [
        storyline,
        day,
        p,
        ids,
        o.fresh ?? [],
        o.n7 ?? ids.length,
        o.trend ?? 'steady',
        o.rule ?? 1,
      ],
    );
  }
  async function pair(p: string, label: string, hours: number) {
    return [
      await makeStory(db.pool, p, at(hours), [label], {
        title: `${label} first headline`,
        url: `https://x.com/${label}-1`,
      }),
      await makeStory(db.pool, p, at(hours + 1), [label], {
        title: `${label} second headline`,
        url: `https://x.com/${label}-2`,
      }),
    ];
  }

  it('picks the top 3 storylines, escalating / new first, and numbers the headlines across the brief', async () => {
    const p = await db.project();
    const day = '2026-11-27';
    const big = await line(p, 'Steady big');
    const esc = await line(p, 'Escalating');
    const nu = await line(p, 'New');
    const small = await line(p, 'Steady small');
    const empty = await line(p, 'Nothing');
    await saveRow(p, big, day, await pair(p, 'big', 0), { n7: 9 });
    await saveRow(p, esc, day, await pair(p, 'esc', 4), {
      n7: 4,
      trend: 'escalating',
    });
    await saveRow(p, nu, day, await pair(p, 'new', 8), { n7: 3, trend: 'new' });
    await saveRow(p, small, day, await pair(p, 'small', 12), { n7: 2 });
    await saveRow(p, empty, day, [], { n7: 0 });

    const top = await topRows(db.pool, p, day);
    expect(top.map((r) => r.title)).toEqual([
      'Escalating',
      'New',
      'Steady big',
    ]);

    const calls: ClaudeCall[] = [];
    const b = (await generateBrief(db.pool, p, day, { llm: smartLlm(calls) }))!;
    expect(b).toMatchObject({
      numbersOk: true,
      linksOk: true,
      attempts: 1,
      problems: [],
    });
    expect(b.sections.map((s) => s.title)).toEqual([
      'Escalating',
      'New',
      'Steady big',
    ]);
    expect(b.sources.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6]);
    // the numbers line and trend wording are code's
    expect(b.sections[0].numbers).toBe(
      'Incidents in the last 7 days: 4; 14 days: 4; 30 days: 4. Usual weekly rate: 1. New since the previous day: 0. Trend: escalating.',
    );
    expect(b.sections[2].trend).toBe('normal');
    expect(calls[0].prompt).toContain('trend = normal');
    expect(b.sections[1].sentences).toBe('Incidents were reported [3].');
    expect(b.rendered).toContain(
      'Incidents were reported [[3]](https://x.com/new-1).',
    );
    expect(b.rendered).toContain(
      '[6] 2026-11-24: [big second headline](https://x.com/big-2)',
    );
    expect(b.rendered).toContain(
      '[5] 2026-11-24: [big first headline](https://x.com/big-1)',
    );
    const { rows } = await db.pool.query(
      `SELECT * FROM brief WHERE project_id = $1`,
      [p],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      numbers_ok: true,
      links_ok: true,
      model: 'claude-haiku-5-5',
      attempts: 1,
    });
    expect(rows[0].storyline_ids).toEqual([esc, nu, big]);
    expect(rows[0].usage).toEqual({
      input: 10,
      output: 5,
      cacheRead: 100,
      cacheCreate: 0,
    });
    await expect(db.pool.query(`UPDATE brief SET text = 'x'`)).rejects.toThrow(
      /append-only/,
    );
    // no rows, no brief
    expect(
      await generateBrief(db.pool, p, '2026-11-01', { llm: smartLlm() }),
    ).toBeNull();
  });

  it('retries a brief that cites another storyline or invents a number, then stores it flagged', async () => {
    const p = await db.project();
    const day = '2026-11-27';
    const a = await line(p, 'A');
    const b2 = await line(p, 'B');
    await saveRow(p, a, day, await pair(p, 'a', 0), { n7: 5, trend: 'new' });
    await saveRow(p, b2, day, await pair(p, 'b', 4), { n7: 4, trend: 'new' });

    // first answer cites storyline B's headline for storyline A and invents "40"; the second is right
    const replies = [
      JSON.stringify(['40 ships burned [3].', 'Incidents were reported [3].']),
      JSON.stringify([
        'Incidents were reported [1].',
        'Incidents were reported [3].',
      ]),
    ];
    let n = 0;
    const good = await generateBrief(db.pool, p, day, {
      llm: () => Promise.resolve(reply(replies[n++])),
    });
    expect(good).toMatchObject({ attempts: 2, numbersOk: true, linksOk: true });
    expect(good!.usage.input).toBe(20);

    // never right: stored once, flagged, with the problems
    const bad = await generateBrief(db.pool, p, day, {
      llm: () => Promise.resolve(reply('not json at all')),
    });
    expect(bad).toMatchObject({
      attempts: 2,
      numbersOk: false,
      linksOk: false,
    });
    expect(bad!.problems).toEqual(['the reply is not a JSON array of strings']);
    const { rows } = await db.pool.query(
      `SELECT numbers_ok, links_ok FROM brief WHERE project_id = $1 ORDER BY created_at`,
      [p],
    );
    expect(rows).toEqual([
      { numbers_ok: true, links_ok: true },
      { numbers_ok: false, links_ok: false },
    ]);
  });

  it('the daily reports: summaries for new incidents once, one brief, posted only when checked', async () => {
    const p = await db.project();
    const day = '2026-11-27';
    await db.pool.query(
      `UPDATE project SET discord_webhook_url = $2 WHERE id = $1`,
      [p, 'https://discord.com/api/webhooks/123/abc'],
    );
    const a = await line(p, 'Alpha');
    const b = await line(p, 'Beta');
    const [a1, a2] = await pair(p, 'alpha', 0);
    const [b1, b2] = await pair(p, 'beta', 4);
    await saveRow(p, a, day, [a1, a2], { n7: 2, fresh: [a2] });
    await saveRow(p, b, day, [b1, b2], { n7: 2 });
    // Beta has no summary yet, so it gets one too; Alpha has new incidents
    const sent: unknown[] = [];
    const send = (_u: string, m: unknown) => (
      sent.push(m),
      Promise.resolve({ ok: true, attempts: 1 })
    );
    const now = new Date(`${day}T04:00:00Z`);
    const r = await runReports(db.pool, p, now, { llm: smartLlm(), send });
    expect(r).toMatchObject({
      summaries: 2,
      flagged: 0,
      posted: true,
      errors: [],
    });
    expect(sent).toHaveLength(1);
    const { rows: sums } = await db.pool.query(
      `SELECT rendered, links_ok, numbers_ok, problems FROM storyline_summary WHERE storyline_id = $1`,
      [a],
    );
    expect(sums[0]).toMatchObject({ links_ok: true, numbers_ok: true });
    expect(sums[0].rendered).toMatch(
      /An incident was reported \[\[\d\]\]\(https:\/\/x\.com\/alpha-\d\)\./,
    );

    // the same day again: no new summaries, no second brief, no second post
    const again = await runReports(db.pool, p, now, { llm: smartLlm(), send });
    expect(again).toMatchObject({ summaries: 0, brief: null, posted: null });
    expect(sent).toHaveLength(1);

    // a brief that fails its check is stored but not posted
    const p2 = await db.project();
    await db.pool.query(
      `UPDATE project SET discord_webhook_url = $2 WHERE id = $1`,
      [p2, 'https://discord.com/api/webhooks/123/abc'],
    );
    const c = await line(p2, 'Gamma');
    await saveRow(p2, c, day, await pair(p2, 'gamma', 0), { n7: 2 });
    const bad = await runReports(db.pool, p2, now, {
      llm: () => Promise.resolve(reply('Uncited prose.')),
      send,
    });
    expect(bad.summaries).toBe(1);
    expect(bad.flagged).toBe(1);
    expect(bad.brief).toMatchObject({ numbersOk: false, linksOk: false });
    expect(bad.posted).toBeNull();
    expect(sent).toHaveLength(1);
  });

  describe('agent answers', () => {
    async function setup() {
      const p = await db.project();
      const s = await line(p, 'Hormuz tanker attacks');
      const A = await makeStory(db.pool, p, at(0), ['navy', 'tanker co'], {
        title: 'Navy disables tanker',
        url: 'https://x.com/A',
      });
      const B = await makeStory(db.pool, p, at(1), ['navy', 'tanker co'], {
        title: 'Navy boards the same tanker',
        url: 'https://x.com/B',
      });
      const C = await makeStory(db.pool, p, at(50), ['navy'], {
        title: 'Mine hits second tanker',
        url: 'https://x.com/C',
      });
      // 24 Nov: only B was counted. Then B was merged into A (the nightly merge), C appeared.
      await saveRow(p, s, '2026-11-24', [B], { n7: 1 });
      await db.pool.query(
        `UPDATE stories SET status = 'merged', merged_into = $1 WHERE id = $2`,
        [A, B],
      );
      await db.pool.query(
        `UPDATE article SET story_id = $1 WHERE story_id = $2`,
        [A, B],
      );
      await saveRow(p, s, '2026-11-26', [A, C], { n7: 2, fresh: [A, C] });
      return { p, s, A, B, C };
    }

    it('diffs the saved rows by primary key and follows merges: a merged story is not new', async () => {
      const { s, A, B, C } = await setup();
      const get = async (d: string) =>
        (
          await db.pool.query(
            `SELECT storyline_id, day::text AS day, n7, n14, n30, baseline_weekly, trend, rule_version, incident_ids, new_incident_ids FROM storyline_day WHERE storyline_id = $1 AND day = $2`,
            [s, d],
          )
        ).rows[0];
      const d = await diffRows(
        db.pool,
        await get('2026-11-24'),
        await get('2026-11-26'),
      );
      expect(d.added).toEqual([C]); // B became A: not removed, A is not added
      expect(d.removed).toEqual([]);
      expect(d.delta).toMatchObject({ n7: 1 });
      // the naive set difference of the two rows would have said the opposite
      const naive = (await get('2026-11-26')).incident_ids.filter(
        (i: string) => i !== B,
      );
      expect(naive.sort()).toEqual([A, C].sort());
    });

    it('answers from the diff with checked citations, and stores it', async () => {
      const { p, s, C } = await setup();
      const calls: ClaudeCall[] = [];
      const llm: Llm = (c) => {
        calls.push(c);
        return Promise.resolve(
          reply(
            calls.length === 1
              ? '{"storyline": 1, "since": "2026-11-24"}'
              : 'One incident was added: a mine hit a second tanker [1]. Incidents in the last 7 days went from 1 to 2 [1].',
          ),
        );
      };
      const r = await ask(
        db.pool,
        p,
        'What is new in the Hormuz storyline since the 24th?',
        {
          llm,
          now: new Date('2026-11-27T10:00:00Z'),
        },
      );
      expect(r).toMatchObject({
        outcome: 'answered',
        storylineId: s,
        sinceDay: '2026-11-24',
        toDay: '2026-11-26',
        numbersOk: true,
        linksOk: true,
        attempts: 2,
      });
      expect(r.sources).toHaveLength(1);
      expect(r.sources[0]).toMatchObject({
        storyId: C,
        url: 'https://x.com/C',
      });
      expect(r.rendered).toContain('[[1]](https://x.com/C)');
      expect(calls[0].prompt).toContain('TODAY: 2026-11-27 (Friday)');
      expect(calls[0].prompt).toContain('1. Hormuz tanker attacks');
      expect(calls[1].prompt).toContain(
        'incidents added since 2026-11-24: 1 (1 listed)',
      );
      expect(calls[1].prompt).toContain(
        'escalation rule version 1 on both days',
      );
      expect(calls[1].prompt).not.toContain('Navy boards the same tanker');
      const { rows } = await db.pool.query(
        `SELECT * FROM agent_answer WHERE project_id = $1`,
        [p],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].facts.added).toEqual([C]);
      expect(rows[0].usage).toEqual({
        input: 20,
        output: 10,
        cacheRead: 200,
        cacheCreate: 0,
      });
      await expect(
        db.pool.query(`UPDATE agent_answer SET text = 'x'`),
      ).rejects.toThrow(/append-only/);
    });

    it('says so when the since day has no saved row, and never recomputes history', async () => {
      const { p } = await setup();
      let n = 0;
      const r = await ask(db.pool, p, 'what changed since the 20th?', {
        llm: () =>
          Promise.resolve(
            reply(
              n++ === 0 ? '{"storyline": 1, "since": "2026-11-20"}' : 'unused',
            ),
          ),
        now: new Date('2026-11-27T10:00:00Z'),
      });
      expect(n).toBe(1); // only the pick call
      expect(r.outcome).toBe('no_history');
      expect(r.text).toBe(
        'There is no saved row for "Hormuz tanker attacks" on 2026-11-20, so I cannot say what changed since then. Days with a saved row: 2026-11-26, 2026-11-24.',
      );
      expect(r.sinceDay).toBe('2026-11-20');
      const none = await ask(db.pool, p, 'unrelated?', {
        llm: () => Promise.resolve(reply('{"storyline": null, "since": null}')),
        now: new Date('2026-11-27T10:00:00Z'),
      });
      expect(none.outcome).toBe('no_storyline');
    });

    it('defaults to yesterday, and needs no model when nothing was added or removed', async () => {
      const { p, s, A, C } = await setup();
      await saveRow(p, s, '2026-11-27', [A, C], { n7: 2 });
      let n = 0;
      const r = await ask(db.pool, p, 'anything new?', {
        llm: () => (
          n++,
          Promise.resolve(reply('{"storyline": 1, "since": null}'))
        ),
        now: new Date('2026-11-28T10:00:00Z'),
      });
      expect(r.sinceDay).toBe('2026-11-27');
      expect(r.outcome).toBe('no_change');
      expect(n).toBe(1);
      const r2 = await ask(db.pool, p, 'anything new since the 26th?', {
        llm: () => (
          n++,
          Promise.resolve(reply('{"storyline": 1, "since": "2026-11-26"}'))
        ),
        now: new Date('2026-11-28T10:00:00Z'),
      });
      expect(r2.text).toContain(
        'No incidents were added to or removed from "Hormuz tanker attacks" between 2026-11-26 and 2026-11-27.',
      );
    });
  });
});
