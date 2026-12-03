/**
 * The shared check and the daily brief. The model is a fake; the SQL parts need
 * TEST_DATABASE_URL (see test-db.ts).
 */
import type { ClaudeCall } from '../../llm/claude-cli';
import type { Source } from '../../db/schema';
import type { RankedStory } from '../stories/ranked';
import { makeStory } from '../test-data';
import { createTestDb, sqlDescribe } from '../test-db';
import {
  generateBrief,
  numbersLine,
  sectionNumbers,
  topStories,
} from './brief';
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

const ranked = (o: Partial<RankedStory> = {}): RankedStory =>
  ({
    id: 's1',
    rank: 2,
    previousRank: 5,
    headlines: 14,
    outlets: 6,
    labels: {
      coverage: 'WIDE',
      momentum: 'SURGING',
      momentumMultiple: 3.4,
      focus: 'TIGHT',
      freshness: 'FRESH',
    },
    ...o,
  }) as RankedStory;

describe('brief numbers', () => {
  it('writes the numbers line and the allowed numbers from the saved ranking', () => {
    expect(numbersLine(ranked(), 40)).toBe(
      'Headlines: 14 from 6 outlets. Rank 2 of 40 incident stories. Rank the day before: 5. Coverage: wide. Momentum: surging (about 3.4x its earlier share).',
    );
    expect(sectionNumbers(ranked(), 40, 8).sort()).toEqual(
      ['14', '6', '2', '40', '8', '5', '3.4'].sort(),
    );
    const fresh = ranked({
      previousRank: null,
      labels: {
        coverage: 'CONCENTRATED',
        momentum: 'STEADY',
        momentumMultiple: null,
        focus: 'BROAD',
        freshness: 'OLD',
      },
    });
    expect(numbersLine(fresh, 3)).toBe(
      'Headlines: 14 from 6 outlets. Rank 2 of 3 incident stories. New in the ranking. Coverage: concentrated. Momentum: steady.',
    );
    expect(sectionNumbers(fresh, 3, 8)).not.toContain('5');
  });
});

/** A model that follows the prompts: cites the first headline listed for each story it writes. */
function smartLlm(log: ClaudeCall[] = []): Llm {
  return (c) => {
    log.push(c);
    const blocks = c.prompt.split(/\nSTORY \d+: /).slice(1);
    const out = blocks.map(
      (b) => `Incidents were reported ${b.match(/\[\d+\]/)?.[0] ?? ''}.`,
    );
    return Promise.resolve(reply(JSON.stringify(out)));
  };
}

sqlDescribe('brief and reports (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('agent')));
  afterAll(() => db.close());

  const t0 = new Date('2026-11-27T06:00:00Z');
  const at = (h: number) => new Date(t0.getTime() + h * 3_600_000);
  const day = '2026-11-27';

  const story = (
    p: string,
    name: string,
    articles: number,
    hours: number,
    label?: 'commentary',
  ) =>
    makeStory(db.pool, p, at(hours), [name], {
      title: `${name} story`,
      url: `https://x.com/${name}`,
      articles,
      ...(label ? { label } : {}),
    });

  it('picks the top 3 incident stories of the day and numbers the headlines across the brief', async () => {
    const p = await db.project();
    const big = await story(p, 'big', 6, 0);
    const mid = await story(p, 'mid', 4, 1);
    const low = await story(p, 'low', 2, 2);
    await story(p, 'tiny', 1, 3);
    await story(p, 'chat', 5, 4, 'commentary');

    const top = await topStories(db.pool, p, day);
    expect(top.total).toBe(4); // commentary is not ranked
    expect(top.stories.map((s) => s.id)).toEqual([big, mid, low]);

    const calls: ClaudeCall[] = [];
    const b = (await generateBrief(db.pool, p, day, { llm: smartLlm(calls) }))!;
    expect(b).toMatchObject({
      numbersOk: true,
      linksOk: true,
      attempts: 1,
      problems: [],
    });
    expect(b.sections.map((s) => [s.storyId, s.title])).toEqual([
      [big, 'big story'],
      [mid, 'mid story'],
      [low, 'low story'],
    ]);
    expect(b.sources.map((s) => s.n)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
    // the numbers line is code's
    expect(b.sections[0].numbers).toContain(
      'Headlines: 6 from 1 outlets. Rank 1 of 4 incident stories.',
    );
    expect(calls[0].prompt).toContain('STORY 2: mid story');
    expect(b.sections[1].sentences).toBe('Incidents were reported [7].');
    expect(b.rendered).toContain(
      'Incidents were reported [[7]](https://x.com/mid).',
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
    expect(rows[0].usage).toEqual({
      input: 10,
      output: 5,
      cacheRead: 100,
      cacheCreate: 0,
    });
    await expect(db.pool.query(`UPDATE brief SET text = 'x'`)).rejects.toThrow(
      /append-only/,
    );
    // no stories yet, no brief
    expect(
      await generateBrief(db.pool, p, '2026-11-01', { llm: smartLlm() }),
    ).toBeNull();
  });

  it('retries a brief that cites another story or invents a number, then stores it flagged', async () => {
    const p = await db.project();
    await story(p, 'a', 3, 0);
    await story(p, 'b', 2, 1);

    // first answer cites story B's headline for story A and invents "40"; the second is right
    const replies = [
      JSON.stringify(['40 ships burned [4].', 'Incidents were reported [4].']),
      JSON.stringify([
        'Incidents were reported [1].',
        'Incidents were reported [4].',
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

  it('the daily report: one brief a day, posted only when checked', async () => {
    const p = await db.project();
    await db.pool.query(
      `UPDATE project SET discord_webhook_url = $2 WHERE id = $1`,
      [p, 'https://discord.com/api/webhooks/123/abc'],
    );
    await story(p, 'alpha', 2, 0);
    const sent: unknown[] = [];
    const send = (_u: string, m: unknown) => (
      sent.push(m),
      Promise.resolve({ ok: true, attempts: 1 })
    );
    const now = new Date(`${day}T04:00:00Z`);
    const r = await runReports(db.pool, p, now, { llm: smartLlm(), send });
    expect(r).toMatchObject({ posted: true, errors: [] });
    expect(r.brief).toMatchObject({ numbersOk: true, linksOk: true });
    expect(sent).toHaveLength(1);

    // the same day again: no second brief, no second post
    const again = await runReports(db.pool, p, now, { llm: smartLlm(), send });
    expect(again).toMatchObject({ brief: null, posted: null });
    expect(sent).toHaveLength(1);

    // a brief that fails its check is stored but not posted
    const p2 = await db.project();
    await db.pool.query(
      `UPDATE project SET discord_webhook_url = $2 WHERE id = $1`,
      [p2, 'https://discord.com/api/webhooks/123/abc'],
    );
    await story(p2, 'gamma', 2, 0);
    const bad = await runReports(db.pool, p2, now, {
      llm: () => Promise.resolve(reply('Uncited prose.')),
      send,
    });
    expect(bad.brief).toMatchObject({ numbersOk: false, linksOk: false });
    expect(bad.posted).toBeNull();
    expect(sent).toHaveLength(1);
  });
});
