/**
 * The researcher: Claude answers a free-form question about a project's saved news by calling
 * the read-only tools in tools.ts, then writing an answer in which every sentence cites [n],
 * a numbered headline it was shown. The claude CLI is run one turn at a time with no native
 * tools (llm/claude-cli.ts), so tools are called through a small JSON protocol:
 *
 *   model -> {"calls":[{"tool":"searchHeadlines","args":{...}}, ...]}   (up to MAX_CALLS per step)
 *   model -> {"answer":"- sentence [3].", "gaps":"what the data cannot say"}
 *
 * Each step re-sends the question and every tool result so far. Before results reach the model,
 * code numbers every headline ([n], by URL), hides URLs and opaque ids, and gives stories and
 * storylines letter names (story-A, line-B: no digits, so the number check cannot trip on an
 * id). The answer goes through checkText (agent/validate.ts) with the numbers of the results as
 * the allowed numbers; one failed check is fed back to the model, the last result is returned
 * with its flags either way.
 */
import { runClaude } from '../llm/claude-cli';
import { LABEL_CONFIG } from '../pipeline/labels/config';
import { checkText, Llm, normalise, renderLinks } from '../pipeline/agent/validate';
import { defaultEmbedder, Embedder } from '../pipeline/stories/embedder';
import { runTool, ToolCtx } from './tools';

export const RESEARCH_CONFIG = {
  maxSteps: 12,
  maxCallsPerStep: 4,
  /** A tool result longer than this is cut (the model is told, and may narrow the call). */
  maxResultChars: 20_000,
  model: LABEL_CONFIG.claudeModel,
  timeoutMs: 240_000,
};

export interface ResearchSource {
  n: number;
  url: string;
  title: string;
  outlet: string | null;
  /** YYYY-MM-DD of the headline (its timestamp, or the day its story first appeared). */
  date: string;
  ts: string | null;
  /** The story the headline is in, as the model saw it (story-A) and as stored. */
  story: string | null;
  /** Empty when the headline has no story. */
  storyId: string;
}

export interface TraceStep {
  step: number;
  kind: 'tools' | 'answer' | 'retry' | 'invalid';
  calls?: {
    tool: string;
    args: unknown;
    ms: number;
    error?: string;
    /** What the model was shown (cut to the limit). */
    result?: string;
    chars?: number;
    truncated?: boolean;
  }[];
  note?: string;
}

export interface ResearchResult {
  question: string;
  /** The answer as the model wrote it, normalised, [n] markers intact. */
  answer: string;
  /** The same with each [n] a link to its headline (markdown). */
  rendered: string;
  /** What the data cannot say, as the model stated it (not cited, not checked). */
  gaps: string;
  /** Headlines the answer cites. */
  sources: ResearchSource[];
  /** Every headline the model was shown. */
  seen: number;
  trace: TraceStep[];
  check: {
    numbersOk: boolean;
    linksOk: boolean;
    badNumbers: string[];
    problems: string[];
    cited: number[];
    /** listIncidents was used: every story marked relevant is cited or named (true when not used). */
    coverageOk?: boolean;
    relevant?: string[];
    uncovered?: string[];
  };
  /** False when the step limit ran out before an answer. */
  answered: boolean;
  steps: number;
  modelCalls: number;
  model: string;
  usage: Record<string, number>;
  storyNames: Record<string, string>;
  storylineNames: Record<string, string>;
}

// ---------------------------------------------------------------------------------------------
// What the model is shown: numbered headlines, letter names, no URLs

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}(?:\.\d+)?Z$/;
const ALIAS_RE = /^(story|line)-[A-Z]{1,3}$/;
const DROP = new Set(['url', 'gkgRecordId', 'copyOf']);
const DATE_KEYS = ['ts', 'firstSeen', 'firstSliceTs', 'sliceTs'];

const letters = (i: number) => {
  let s = '';
  for (let n = i; ; n = Math.floor(n / 26) - 1) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    if (n < 26) break;
  }
  return s;
};

export class Registry {
  readonly sources: ResearchSource[] = [];
  private byUrl = new Map<string, ResearchSource>();
  private rank = new Map<string, number>();
  readonly story = new Map<string, string>(); // uuid -> story-A
  readonly line = new Map<string, string>(); // uuid -> line-A
  private back = new Map<string, string>(); // alias -> uuid
  /** Numbers (counts, rates) and dates the results state; the answer may use them. */
  readonly numbers = new Set<string>();
  readonly dates = new Set<string>();
  /** Sources actually shown to the model (a cut result hides the tail). */
  readonly shown = new Set<number>();

  private alias(kind: 'story' | 'line', id: string): string {
    const m = kind === 'story' ? this.story : this.line;
    let a = m.get(id.toLowerCase());
    if (!a) {
      a = `${kind}-${letters(m.size)}`;
      m.set(id.toLowerCase(), a);
      this.back.set(a, id.toLowerCase());
    }
    return a;
  }

  /** Aliases in tool arguments back to ids (and "story-A" inside any string value). */
  resolveArgs(v: unknown): unknown {
    if (typeof v === 'string') {
      const t = v.trim();
      if (ALIAS_RE.test(t)) {
        const id = this.back.get(t);
        if (!id) throw new Error(`unknown name ${t}: only names from earlier results exist`);
        return id;
      }
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => this.resolveArgs(x));
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.resolveArgs(x)]));
    return v;
  }

  private register(o: Record<string, any>): number {
    const url = String(o.url);
    let s = this.byUrl.get(url);
    const rank = DATE_KEYS.findIndex((k) => typeof o[k] === 'string');
    // a headline's own timestamp beats the day its story began, which beats an alert slice
    if (s && rank >= 0 && rank < (this.rank.get(url) ?? 99)) {
      const when = o[DATE_KEYS[rank]] as string;
      s.ts = when;
      s.date = when.slice(0, 10);
      this.rank.set(url, rank);
    }
    if (s && !s.story && typeof o.story === 'string' && UUID_RE.test(o.story)) {
      s.story = this.alias('story', o.story);
      s.storyId = o.story;
    }
    if (!s) {
      const when = DATE_KEYS.map((k) => o[k]).find((x) => typeof x === 'string') as string | undefined;
      const story = typeof o.story === 'string' && UUID_RE.test(o.story) ? o.story : null;
      s = {
        n: this.sources.length + 1,
        url,
        title: String(o.title),
        outlet: (o.outlet ?? o.source ?? null) as string | null,
        date: when ? when.slice(0, 10) : '',
        ts: when ?? null,
        story: story ? this.alias('story', story) : null,
        storyId: story ?? '',
      };
      this.sources.push(s);
      this.byUrl.set(url, s);
      this.rank.set(url, rank < 0 ? 99 : rank);
    }
    return s.n;
  }

  /** Replace ids, number the headlines, shorten timestamps, drop nulls; collect numbers and dates. */
  present(v: unknown, key = ''): unknown {
    if (v === null || v === undefined) return undefined;
    if (typeof v === 'number') {
      this.numbers.add(String(v));
      if (!Number.isInteger(v)) this.numbers.add(String(Math.round(v * 100) / 100));
      return v;
    }
    if (typeof v === 'string') {
      if (UUID_RE.test(v)) return this.alias(['id', 'mergedInto', 'storyline'].includes(key) ? 'line' : 'story', v);
      const m = ISO_RE.exec(v);
      if (m) {
        this.dates.add(m[1]);
        this.addTime(m[2]);
        return `${m[1]} ${m[2]}Z`;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) this.dates.add(v);
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => this.present(x, key)).filter((x) => x !== undefined);
    if (typeof v === 'object') {
      const o = v as Record<string, any>;
      const out: Record<string, unknown> = {};
      if (typeof o.url === 'string' && typeof o.title === 'string') out.n = this.register(o);
      for (const [k, x] of Object.entries(o)) {
        if (DROP.has(k)) continue;
        const p = this.present(x, k);
        if (p !== undefined) out[k] = p;
      }
      return out;
    }
    return v;
  }

  private addTime(hhmm: string) {
    for (const x of hhmm.split(':')) {
      this.numbers.add(String(Number(x)));
      this.numbers.add(x);
    }
  }

  /** Marks the sources whose number appears in the text the model will read. */
  markShown(text: string) {
    for (const m of text.matchAll(/"n":(\d+)/g)) this.shown.add(Number(m[1]));
  }
}

// ---------------------------------------------------------------------------------------------
// Prompt

const TOOL_DOC = `TOOLS (arguments are JSON; every result is JSON; dates are UTC, YYYY-MM-DD):
- searchHeadlines {query?, from?, to?, place?, org?, outlet?, label?, limit?, offset?}
    Original headlines, each with n (its citation number), title, outlet, ts, story, label, confidence,
    counted (true = the pipeline counts it as an incident headline), copies and outletCount (near-identical
    copies run by other outlets; they share the original's story and label). "matching" is how many headlines
    pass the filters before the query ranks them. query = free text (ranked by meaning and by words in the
    headline; sim is similarity, words is how many query words the headline has). Without query, results are oldest
    first, so page with offset. place/org/outlet are substrings; label is "incident" or "commentary"
    (incident = counted). limit default 20, max 50. A search for something absent returns weak hits or none: read sim.
- getStory {id, limit?, offset?}
    One story (cluster of headlines about the same event): all its headlines oldest first (copy:true marks near copies),
    outlets, places, orgs, first/last seen, the pipeline's label for it, the storylines it is in, stories merged into it.
- listStorylines {}   Storylines (situations made of incident stories) with their latest counts and trend.
- getStorylineHistory {id, alerts?}   A storyline day by day: counts, trend (normal / new / escalating), incident stories that began each day (newest 5), the runs of days with the same trend, how many alert slices touched its stories (alerts:true lists them).
- getDay {date}   One day: storyline rows, alerts and incident stories first seen that day. Alerts come in two scopes: "project"
    (a volume spike over the whole project, no story attached; fired ones are merged into bursts with articles seen against expected) and "story"
    (one story's burst; fired or suppressed with a reason such as not_top_ranked or spike_cooldown). A fired alert counts 15-minute slices.
- dailyCounts {from?, to?}   Per day: headlines, near copies, incident headlines, incident stories begun, alerts fired / suppressed.
- listIncidents {from?, to?, contains?, limit?, offset?}   EVERY incident story first seen in the range, oldest first, one line each
    (earliest headline, reason, headlines, outlets, first/last seen). Complete, not ranked: use it for "what happened", "list all",
    timelines and counts, then open stories with getStory. contains = substring any headline must have (e.g. "tanker"). "total" tells
    you if you must page with offset. Many stories can be the same real event reported separately: group them yourself and say so.
- listEntities {type, contains?, limit?}   type is place, org or outlet: names with how many stories and incident stories carry them.
    Names are raw GDELT strings (noisy). To find what an actor is linked to, search with org=/place= and read the headlines.`;

const SYSTEM = (info: string) =>
  [
    `You are a research analyst. You answer questions about one news dataset: ${info}`,
    'You can only learn about it through the tools below. Call them as often as you need (you have a limited number of steps), then answer.',
    '',
    TOOL_DOC,
    '',
    'HOW TO REPLY. Every reply is exactly one JSON object and nothing else.',
    `To use tools: {"calls":[{"tool":"searchHeadlines","args":{"query":"tanker seized"}}]}   (up to ${RESEARCH_CONFIG.maxCallsPerStep} calls; independent calls together)`,
    'To finish: {"answer":"...","gaps":"...","relevant":["story-A",...]}   (relevant: required once you have called listIncidents)',
    '',
    'RULES FOR THE ANSWER',
    '- Use only what tool results say. No outside knowledge, no guessing, no predictions, no advice.',
    '- Write the answer as bullet lines starting "- ", one factual sentence each. Every sentence must end with one or more [n] citations (before its full stop) naming the headlines that say it, e.g. "- On 2026-11-24 a tanker was reported seized [12][15]." Cite only n values you were shown. No headings, no numbered lists, no sentence without a citation.',
    '- Dates are YYYY-MM-DD, taken from the results. Numbers: only numbers that appear in the results (counts, rates) or in a headline you cite in that sentence, written as digits. Do not add, subtract or estimate.',
    '- Say what a headline says, no more. "Iran says" is an attribution, not a fact: keep the attribution. A headline is not proof that an event happened; several outlets repeating one claim is one claim.',
    '- Stories are automatic clusters and can be wrong: one story can mix several events, and one event can be split across stories. Tell separate incidents apart by their story name (story-A) and by the headlines themselves, and name the story in the sentence when it matters. If the headlines in a story look like different events, say so.',
    '- Check the premise of the question. If it names a kind of event ("seizure", "alert"), search for that exact kind; if no headline shows it, say so plainly in "gaps" instead of answering about a nearby kind of event without saying so. For "first" or "latest", confirm with searches restricted to the first or last days of the data (from/to), not only from what you happened to read.',
    '- "gaps": one to three plain sentences (no citations) saying what the data does not show or you could not verify: missing days, events asked about that no headline mentions, searches that came back empty, clusters that look mixed. If nothing is missing, say what you did not check. Never put facts about the world in gaps.',
    '- If the data has no evidence for something asked, say that in "gaps" instead of filling it in.',
    '- For "list", "what happened" or timeline questions: be complete, not selective. Read listIncidents for the whole range (page with offset until you have seen "total"), then add "relevant":["story-A",...] to your answer object: EVERY incident story from listIncidents that bears on the question. Code checks that each relevant story is either cited (a [n] headline from that story) or named in the answer text, e.g. "- On 2026-11-16 Iran said six tankers hit mines [31] (same claim also in story-F, story-G)." Uncovered stories are sent back to you. Merge only reports of the same event; one short line per event is better than dropping events; a long answer is fine.',
  ].join('\n');

/** The first complete JSON object in the text (a reply may repeat itself or add words around it). */
function parseReply(text: string): Record<string, any> | null {
  for (let from = text.indexOf('{'); from >= 0; from = text.indexOf('{', from + 1)) {
    let depth = 0;
    let inStr = false;
    for (let i = from; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (ch === '\\') i++;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          const o = JSON.parse(text.slice(from, i + 1));
          if (o && typeof o === 'object' && !Array.isArray(o)) return o;
        } catch {
          // not JSON: try the next brace
        }
        break;
      }
    }
  }
  return null;
}

export interface ResearchOptions {
  llm?: Llm;
  model?: string;
  maxSteps?: number;
  embedder?: Embedder;
  /** Called after each step (progress for scripts). */
  onStep?: (s: TraceStep) => void;
  /** Earlier turns of a conversation, oldest first: context for follow-up questions only. */
  history?: { question: string; answer: string }[];
}

/** Name, span and size of the project, for the system prompt. */
async function datasetInfo(c: ToolCtx): Promise<string> {
  const { rows } = await c.pool.query(
    `SELECT p.name, min(a.ts) AS lo, max(a.ts) AS hi,
            count(*) FILTER (WHERE a.duplicate_of IS NULL)::int AS originals, count(*)::int AS total
       FROM project p JOIN article a ON a.project_id = p.id WHERE p.id = $1 GROUP BY p.name`,
    [c.projectId],
  );
  const r = rows[0];
  if (!r) return 'an empty project.';
  return (
    `"${r.name}": news headlines from GDELT, ${r.lo.toISOString().slice(0, 10)} to ${r.hi.toISOString().slice(0, 10)} (UTC), ` +
    `${r.originals} distinct headlines plus ${r.total - r.originals} near copies. Headlines are labelled incident or commentary by a model; ` +
    'headlines are grouped into stories, stories into storylines, and a detector fires or suppresses alerts on story bursts.'
  );
}

export async function research(
  c: ToolCtx,
  question: string,
  opts: ResearchOptions = {},
): Promise<ResearchResult> {
  const llm: Llm = opts.llm ?? runClaude;
  const model = opts.model ?? RESEARCH_CONFIG.model;
  const maxSteps = opts.maxSteps ?? RESEARCH_CONFIG.maxSteps;
  const ctx: ToolCtx = { ...c, embedder: c.embedder ?? opts.embedder ?? defaultEmbedder() };
  const reg = new Registry();
  const system = SYSTEM(await datasetInfo(c));
  const log: string[] = [];
  const trace: TraceStep[] = [];
  const usage: Record<string, number> = {};
  let modelCalls = 0;
  let retries = 0;
  let usedListIncidents = false;
  let final: { text: string; gaps: string; check: ResearchResult['check'] } | null = null;

  // numbers of the question may be repeated in an answer
  for (const m of question.match(/\d+(?:\.\d+)?/g) ?? []) reg.numbers.add(m);

  // earlier turns: only to understand what a follow-up refers to; their [n] numbers are gone
  const earlier: string[] = (opts.history ?? []).length
    ? [
        'EARLIER IN THIS CONVERSATION (context only, to understand what the new question refers to. Its [n] citations do not exist in this turn: do not cite them, and call tools again for any evidence you use):',
        ...(opts.history ?? []).slice(-4).flatMap((h, k) => [
          `[turn ${k + 1}] Q: ${h.question}`,
          `A: ${h.answer.replace(/\[\d+\]/g, '').slice(0, 3000)}`,
        ]),
        '',
      ]
    : [];

  const step = (s: TraceStep) => {
    trace.push(s);
    opts.onStep?.(s);
  };

  for (let i = 1; i <= maxSteps; i++) {
    const last = i === maxSteps;
    const prompt = [
      ...earlier,
      `QUESTION: ${question}`,
      '',
      log.length ? 'WHAT YOU HAVE DONE SO FAR:' : 'You have not called any tool yet.',
      ...log,
      '',
      `Step ${i} of ${maxSteps}.` +
        (last
          ? ' This is your last step: reply with {"answer":...,"gaps":...} now, from what you have.'
          : ' Reply with the next JSON object.'),
    ].join('\n');
    const r = await llm({ model, system, prompt, timeoutMs: RESEARCH_CONFIG.timeoutMs });
    modelCalls++;
    for (const [k, v] of Object.entries(r.usage ?? {})) usage[k] = (usage[k] ?? 0) + v;
    const reply = parseReply(r.text);

    if (!reply || (!reply.answer && !Array.isArray(reply.calls) && !reply.tool)) {
      step({ step: i, kind: 'invalid', note: r.text.slice(0, 300) });
      log.push(`[step ${i}] Your reply was not a JSON object with "calls" or "answer". Reply with exactly one JSON object.`);
      continue;
    }

    if (typeof reply.answer === 'string' && !reply.calls && !reply.tool) {
      const shown = reg.sources.filter((s) => reg.shown.has(s.n));
      const c1 = checkText({
        text: reply.answer,
        sources: shown,
        rowNumbers: reg.numbers,
        dates: [...reg.dates, ...reg.sources.map((s) => s.date).filter(Boolean)],
      });
      const check = {
        numbersOk: c1.numbersOk,
        linksOk: c1.linksOk,
        badNumbers: c1.badNumbers,
        problems: [...c1.problems],
        cited: c1.cited,
        coverageOk: true,
        relevant: [] as string[],
        uncovered: [] as string[],
      };
      // two-pass coverage: every story the model marked relevant must be cited or named
      if (usedListIncidents) {
        const rel: string[] = Array.isArray(reply.relevant)
          ? reply.relevant.filter((x: unknown) => typeof x === 'string').map((x: string) => x.trim())
          : [];
        if (!Array.isArray(reply.relevant)) {
          check.problems.push('You called listIncidents but gave no "relevant" list: add every incident story that bears on the question.');
        }
        const citedStories = new Set(
          shown.filter((x) => c1.cited.includes(x.n) && x.story).map((x) => x.story as string),
        );
        const named = new Set(reply.answer.match(/story-[A-Z]+/g) ?? []);
        check.relevant = rel;
        check.uncovered = rel.filter((a) => !citedStories.has(a) && !named.has(a));
        if (check.uncovered.length)
          check.problems.push(
            `These stories you marked relevant are neither cited nor named in the answer: ${check.uncovered.join(', ')}. ` +
              'Add a line for each distinct event among them (cite a headline from it), or name it next to the line it repeats.',
          );
        check.coverageOk = Array.isArray(reply.relevant) && check.uncovered.length === 0;
      }
      final = { text: reply.answer, gaps: typeof reply.gaps === 'string' ? reply.gaps : '', check };
      const ok = check.numbersOk && check.linksOk && check.coverageOk;
      step({
        step: i,
        kind: 'answer',
        note: ok
          ? 'checks pass' + (usedListIncidents ? ` (coverage ${check.relevant.length} relevant stories)` : '')
          : 'checks failed' + (check.uncovered.length ? ` (${check.uncovered.length} relevant stories uncovered)` : ''),
      });
      if (ok) break;
      if (retries >= 2 || last) break;
      retries++;
      log.push(
        `[step ${i}] You answered:\n${reply.answer.trim()}\nThe checker rejected it:\n${check.problems.map((p) => `- ${p}`).join('\n')}\n` +
          'Fix every problem (cite shown headlines, drop numbers the results do not state, or call tools for missing evidence) and reply with the corrected {"answer":...,"gaps":...}.',
      );
      step({ step: i, kind: 'retry', note: `${check.problems.length} problems fed back` });
      continue;
    }

    // tool calls
    const raw: { tool: string; args?: unknown }[] = Array.isArray(reply.calls)
      ? reply.calls
      : [{ tool: reply.tool, args: reply.args }];
    const calls = raw.slice(0, RESEARCH_CONFIG.maxCallsPerStep);
    const done: NonNullable<TraceStep['calls']> = [];
    const lines: string[] = [];
    for (const call of calls) {
      const name = String(call?.tool ?? '');
      const t0 = Date.now();
      try {
        const args = reg.resolveArgs(call?.args ?? {});
        const result = await runTool(ctx, name, args);
        if (name === 'listIncidents') usedListIncidents = true;
        const presented = reg.present(result);
        let text = JSON.stringify(presented);
        const chars = text.length;
        const truncated = chars > RESEARCH_CONFIG.maxResultChars;
        if (truncated)
          text = text.slice(0, RESEARCH_CONFIG.maxResultChars) +
            ` …[result cut: ${chars} characters; narrow the call or page with limit/offset]`;
        reg.markShown(text);
        done.push({ tool: name, args: call?.args ?? {}, ms: Date.now() - t0, result: text, chars, truncated });
        lines.push(`[call] ${name} ${JSON.stringify(call?.args ?? {})}\n[result] ${text}`);
      } catch (e) {
        const msg = (e as Error).message;
        done.push({ tool: name, args: call?.args ?? {}, ms: Date.now() - t0, error: msg });
        lines.push(`[call] ${name} ${JSON.stringify(call?.args ?? {})}\n[error] ${msg}`);
      }
    }
    if (raw.length > calls.length) lines.push(`[note] only the first ${calls.length} calls were run`);
    log.push(`[step ${i}]\n${lines.join('\n')}`);
    step({ step: i, kind: 'tools', calls: done });
  }

  const shown = reg.sources.filter((s) => reg.shown.has(s.n));
  const text = final ? normaliseKeepLines(final.text) : '';
  const cited = new Set(final?.check.cited ?? []);
  return {
    question,
    answer: text,
    rendered: renderLinks(text, shown),
    gaps: final?.gaps ?? '',
    sources: shown.filter((s) => cited.has(s.n)),
    seen: shown.length,
    trace,
    check: final?.check ?? {
      numbersOk: false,
      linksOk: false,
      badNumbers: [],
      problems: ['no answer within the step limit'],
      cited: [],
      coverageOk: false,
      relevant: [],
      uncovered: [],
    },
    answered: !!final,
    steps: trace.filter((t) => t.kind !== 'retry').length,
    modelCalls,
    model,
    usage,
    storyNames: Object.fromEntries([...reg.story].map(([id, a]) => [a, id])),
    storylineNames: Object.fromEntries([...reg.line].map(([id, a]) => [a, id])),
  };
}

/** Bullets stay on their own lines; everything else as normalise() writes it. */
function normaliseKeepLines(text: string): string {
  return text
    .split(/\n+/)
    .map((l) => normalise(l))
    .filter(Boolean)
    .join('\n');
}
