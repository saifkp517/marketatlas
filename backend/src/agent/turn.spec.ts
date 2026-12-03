/**
 * Agent turns with a fake runner: it calls the turn's tools the way the CLI would, then replies
 * with a scripted text. No CLI, no database.
 */
import type { AgentRunner, AgentTurn } from '../llm/claude-agent';
import type { Capability } from './capabilities';
import { checkAnswer, splitGaps } from './check';
import { Registry } from './citations';
import { runAgentTurn, turnPrompt } from './turn';

const ctx = { pool: { query: async () => ({ rows: [] }) } as any, projectId: 'p', embedder: {} as any };

const headlines: Capability = {
  name: 'searchHeadlines',
  description: '',
  inputSchema: { type: 'object' },
  evidence: true,
  run: async (t) => {
    const text = JSON.stringify(
      t.reg.present({
        matching: 7,
        results: [
          { url: 'https://a', title: 'Tanker seized near Hormuz', ts: '2026-11-24T08:00:00Z' },
          { url: 'https://b', title: 'Iran says 6 tankers hit mines', ts: '2026-11-16T10:00:00Z' },
        ],
      }),
    );
    t.reg.markShown(text);
    return text;
  },
};

/** A runner that makes the given tool calls, then returns the next scripted reply. */
function fake(script: { calls?: string[]; reply: string }[]): AgentRunner & { seen: AgentTurn[] } {
  const seen: AgentTurn[] = [];
  return {
    seen,
    async runTurn(t) {
      seen.push(t);
      const s = script[seen.length - 1];
      for (const name of s.calls ?? []) await t.tools.call(name, {});
      return { text: s.reply, model: t.model, usage: { input: 10, output: 5 }, costUsd: 0.01, numTurns: 1 };
    },
  };
}

const opts = (runner: AgentRunner, extra = {}) => ({
  runner,
  capabilities: [headlines],
  datasetInfo: 'a test dataset.',
  ...extra,
});

describe('runAgentTurn', () => {
  it('a greeting uses no tools and is not checked', async () => {
    const runner = fake([{ reply: 'Hi! Ask me anything about the Hormuz news.' }]);
    const r = await runAgentTurn(ctx, 'hi', opts(runner));
    expect(r.trace).toEqual([]);
    expect(r.check).toMatchObject({ checked: false, ok: true });
    expect(r.attempts).toBe(1);
    expect(runner.seen[0].system).toMatch(/Greetings, thanks, small talk/);
  });

  it('an evidence answer that cites what it was shown passes, and renders links', async () => {
    const runner = fake([
      {
        calls: ['searchHeadlines'],
        reply:
          'Two reports stand out.\n- On 2026-11-24 a tanker was reported seized near Hormuz [1].\n- Iran says 6 tankers hit mines [2].\nGaps: I did not read beyond the first page of 7 matches.',
      },
    ]);
    const r = await runAgentTurn(ctx, 'any seizures?', opts(runner));
    expect(r.check).toMatchObject({ checked: true, ok: true, cited: [1, 2] });
    expect(r.sources.map((s) => s.url)).toEqual(['https://a', 'https://b']);
    expect(r.rendered).toContain('[[1]](https://a)');
    expect(r.costUsd).toBeCloseTo(0.01);
  });

  it('an uncited claim or an invented number is sent back once, and the fix is kept', async () => {
    const runner = fake([
      { calls: ['searchHeadlines'], reply: 'A tanker was seized on 2026-11-24.\n- 40 tankers were hit [2].' },
      { reply: '- On 2026-11-24 a tanker was reported seized [1].' },
    ]);
    const r = await runAgentTurn(ctx, 'any seizures?', opts(runner));
    expect(r.attempts).toBe(2);
    expect(r.check.ok).toBe(true);
    const retry = runner.seen[1].prompt;
    expect(retry).toMatch(/sentence without a valid \[n\] citation/);
    expect(retry).toMatch(/number 40/);
  });

  it('a second failure is returned flagged', async () => {
    const runner = fake([
      { calls: ['searchHeadlines'], reply: 'Tankers were seized repeatedly.\n- More detail here.' },
      { reply: 'Tankers were seized repeatedly.\n- More detail here.' },
    ]);
    const r = await runAgentTurn(ctx, 'q', opts(runner));
    expect(r.attempts).toBe(2);
    expect(r.check.ok).toBe(false);
    expect(r.check.problems.length).toBeGreaterThan(0);
  });

  it('a session registry keeps [n] across turns', async () => {
    const reg = new Registry();
    await runAgentTurn(ctx, 'q1', opts(fake([{ calls: ['searchHeadlines'], reply: '- A tanker was reported seized [1].' }]), { reg }));
    // second turn: no tools, but it cites [1] from the earlier answer, which still exists
    const r = await runAgentTurn(
      ctx,
      'which outlet was that?',
      opts(fake([{ reply: 'That was the tanker seizure report [1].' }]), {
        reg,
        history: [
          { role: 'user', text: 'q1' },
          { role: 'assistant', text: '- A tanker was reported seized [1].' },
        ],
      }),
    );
    expect(r.check).toMatchObject({ checked: true, ok: true, cited: [1] });
  });
});

describe('checkAnswer', () => {
  const reg = () => {
    const r = new Registry();
    r.markShown(JSON.stringify(r.present([{ url: 'https://a', title: 'Tanker seized', ts: '2026-11-24T08:00:00Z' }])));
    return r;
  };

  it('exempts a framing opener, questions and the Gaps section (numbers still checked)', () => {
    const c = checkAnswer({
      text: 'Here is what I found.\nA tanker was reported seized [1].\nWant me to look at the days after?\nGaps: no headline after 2026-11-24 mentions it.',
      reg: reg(),
      evidence: true,
    });
    expect(c).toMatchObject({ checked: true, ok: true });
    const bad = checkAnswer({ text: 'A tanker was reported seized [1].\nGaps: 99 searches came back empty.', reg: reg(), evidence: true });
    expect(bad.numbersOk).toBe(false);
  });

  it('tools used but nothing cited and no gaps is a problem; an honest "nothing found" passes', () => {
    expect(checkAnswer({ text: 'Nothing about that.', reg: reg(), evidence: true }).ok).toBe(false);
    expect(checkAnswer({ text: 'Nothing about that.\nGaps: no headline mentions a seizure.', reg: reg(), evidence: true }).ok).toBe(true);
  });

  it('a citation to a headline never shown fails even without tools', () => {
    const c = checkAnswer({ text: 'See [9].', reg: new Registry(), evidence: false });
    expect(c).toMatchObject({ checked: true, linksOk: false });
  });

  it('finds the Gaps line however it is marked up', () => {
    expect(splitGaps('x [1].\n**Gaps:** none').gaps).toBe('none');
    expect(splitGaps('x [1].\n- Gaps: none').gaps).toBe('none');
    expect(splitGaps('x [1].').gaps).toBe('');
  });
});

describe('turnPrompt', () => {
  it('is the bare message without history, and carries recent messages with it', () => {
    expect(turnPrompt('hi')).toBe('hi');
    const p = turnPrompt('and after?', [
      { role: 'user', text: 'what happened on 2026-11-24?' },
      { role: 'assistant', text: 'A tanker was seized [1].' },
    ]);
    expect(p).toMatch(/USER: what happened on 2026-11-24\?\nYOU: A tanker was seized \[1\]\./);
    expect(p).toMatch(/NEW MESSAGE FROM THE USER:\nand after\?$/);
  });
});
