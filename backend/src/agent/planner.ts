/**
 * Planning a watcher (the kitchen's one job, plan_watcher). From the steward's brief of who the
 * user is and what they want watched:
 *   a. Sonnet turns the brief into a name and a few search prompts, one angle each (no tools)
 *   b. code runs searchCorpus on each prompt over the last 15 days of headlines. A thin angle
 *      (best cosine < minBestCosine) gets one Sonnet rewrite, shown its nearest headlines for how
 *      the news phrases it; still thin, it is dropped and Haiku tells the user why
 *   c. Haiku writes the user a plain-English message from the headlines: what is going on, why
 *      it matters to them, practical advice, and what it would watch, and asks whether to set it up
 * The plan (name, prompts) is saved on the job; on the user's yes the steward's create_watcher builds
 * the watcher from it (theme-based creation, not built yet).
 */
import { allCountries } from '../setup/sources';
import { runClaude } from '../llm/claude-cli';
import { searchCorpus, SearchHit } from '../storage/search';

export const PLANNER_CONFIG = {
  planModel: 'claude-sonnet-5-5',
  writeModel: 'claude-haiku-5-5',
  minPrompts: 3,
  maxPrompts: 10,
  promptChars: 120,
  nameChars: 60,
  /** Headlines per prompt. */
  k: 15,
  /** An angle whose best match is below this is thin: rewritten once, then dropped. */
  minBestCosine: 0.5,
  /** Nearest headlines shown to the rewrite as hints. */
  hintHeadlines: 5,
  timeoutMs: 180_000,
};

/** Where a planning job is, for the chat's live view: the step and a short detail. */
export interface PlanProgress {
  stage: 'angles' | 'headlines' | 'rewrite' | 'writing';
  detail: string;
  /** headlines: angles searched so far, and how many there are. */
  done?: number;
  total?: number;
}

export interface WatcherPlan {
  name: string;
  prompts: string[];
  /** Local angles only: prompt -> GDELT (FIPS) country codes its search is limited to. */
  countries?: Record<string, string[]>;
}

export interface PlanResult {
  plan: WatcherPlan;
  message: string;
  /** Headlines found per kept prompt, in prompt order. */
  found: { prompt: string; results: SearchHit[] }[];
  /** Thin angles: rewritten (from -> to), and dropped (with their best cosine). */
  rewritten: { from: string; to: string }[];
  dropped: { prompt: string; best: number }[];
  usage: Record<string, number>;
}

const PLAN_SYSTEM = [
  'You plan a news watcher for one person. You get a short brief: who they are, what they want watched, where, and why.',
  'The watcher matches English news headlines from around the world against a few search prompts, by meaning (embeddings), not keywords.',
  'Write the prompts:',
  '- Each prompt is one angle of what they care about, written like a short headline topic (3 to 10 words), e.g. "resin supply chain", "supply chain disruptions in Vietnam", "plastics and resin regulation in Vietnam".',
  '- Cover every angle the brief names, including the place, the products or companies, the risks and the rules that touch their decision. Add an angle they did not name only when it plainly feeds the same decision.',
  `- As many as the topic needs: ${PLANNER_CONFIG.minPrompts} for a narrow topic, up to ${PLANNER_CONFIG.maxPrompts} for a broad one. No two prompts on the same angle.`,
  '- Plain words a headline would use. No quotes, boolean operators, dates or site names.',
  '- Countries: tag a prompt with countries only when the angle is local (news from there matters, news elsewhere does not), e.g. "coal prices in India" -> ["India"]. Leave global angles (world prices, shipping lanes, global supply) untagged. Full English country names.',
  'Name: a short plain name for the watcher (under 6 words).',
  'Reply with only this JSON, nothing else: {"name": "...", "prompts": [{"prompt": "...", "countries": ["India"]}, {"prompt": "..."}]}',
].join('\n');

const REWRITE_SYSTEM = [
  'You fix search prompts for a news watcher that matches English headlines by meaning. Some prompts matched almost nothing.',
  'For each one you get the nearest headlines in the last 15 days, as hints for how the news phrases that subject. Rewrite the prompt so it reads like the way headlines talk about the same angle (3 to 10 plain words).',
  '- Keep the same angle and what the user cares about. Do not switch to the subject of a hint headline if it is a different angle.',
  '- No quotes, operators, dates or site names.',
  'Reply with only JSON: {"rewrites": ["...", "..."]}, one per prompt, in the same order.',
].join('\n');

const WRITE_SYSTEM = [
  'You are a knowledgeable colleague of the person in the brief. You have just read the latest news headlines on what they care about and you are telling them, in a chat message, what you found.',
  '- Plain English, warm and direct, like a message from a colleague who knows their business. Short paragraphs; at most a few "- " bullets when they help. No headings.',
  '- Say what is going on and why it matters for them in particular (their business, place and decision from the brief). Then give practical advice.',
  '- Facts only from the headlines below. Never add facts, numbers, names or dates that are not in them, and never use what you remember about the world. If the headlines say little about an angle, say so in a few words.',
  '- Advice is framed as advice ("it may be worth...", "I would keep an eye on..."), never as fact, and never a prediction stated as fact.',
  '- Do not list or quote headlines, do not number them, no [n] markers, no URLs, no source names unless one matters.',
  '- If DROPPED ANGLES are listed, say in a sentence or two, in plain words, that the news barely covers them right now, so you left them out (they can be added back later).',
  '- End by saying in plain words what you would watch for them (the angles of the plan, said naturally, not as a list of search terms), then ask whether to set it up.',
  '- Do not promise anything beyond the watch itself: no weekly updates, emails, reports or alerts.',
  '- 150 to 300 words.',
].join('\n');

/** The first {...} in a model reply, parsed; tolerates trailing commas. Null when none. */
function looseJson(text: string): Record<string, unknown> | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0].replace(/,\s*([\]}])/g, '$1')) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}

const add = (a: Record<string, number>, b?: Record<string, number>) => {
  for (const [k, v] of Object.entries(b ?? {})) a[k] = (a[k] ?? 0) + v;
};

/** Reads the planner's JSON reply; throws a readable error when it is not a usable plan. */
/**
 * Reads the planner's JSON reply; throws a readable error when it is not a usable plan.
 * A prompt is a string or {prompt, countries}; country names become GDELT (FIPS) codes through
 * `fips` (lower-cased name -> code), and names it doesn't know are dropped.
 */
export function parsePlan(
  text: string,
  fips: Map<string, string> = new Map(),
): WatcherPlan {
  const j = looseJson(text) as { name?: unknown; prompts?: unknown } | null;
  if (!j) throw new Error('the planner did not reply with JSON');
  const name = (typeof j.name === 'string' ? j.name : '')
    .trim()
    .slice(0, PLANNER_CONFIG.nameChars);
  const seen = new Set<string>();
  const prompts: string[] = [];
  const countries: Record<string, string[]> = {};
  for (const raw of Array.isArray(j.prompts) ? j.prompts : []) {
    const o = (raw && typeof raw === 'object' ? raw : { prompt: raw }) as {
      prompt?: unknown;
      countries?: unknown;
    };
    const p = (typeof o.prompt === 'string' ? o.prompt : '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, PLANNER_CONFIG.promptChars);
    if (!p || seen.has(p.toLowerCase())) continue;
    seen.add(p.toLowerCase());
    prompts.push(p);
    const ccs = [
      ...new Set(
        (Array.isArray(o.countries) ? o.countries : [])
          .map((c) => fips.get(String(c).trim().toLowerCase()))
          .filter((c): c is string => !!c),
      ),
    ];
    if (ccs.length) countries[p] = ccs;
    if (prompts.length >= PLANNER_CONFIG.maxPrompts) break;
  }
  if (!name) throw new Error('the planner gave no name');
  if (!prompts.length) throw new Error('the planner gave no search prompts');
  return { name, prompts, countries };
}

/** GDELT's country list as lower-cased name -> FIPS code. */
export async function fipsByName(): Promise<Map<string, string>> {
  return new Map(
    (await allCountries()).map((c) => [c.name.toLowerCase(), c.fips]),
  );
}

export async function planWatcher(
  brief: string,
  o: {
    signal?: AbortSignal;
    search?: typeof searchCorpus;
    onProgress?: (p: PlanProgress) => void;
    /** Replaces the GDELT country list lookup (tests). */
    fips?: () => Promise<Map<string, string>>;
  } = {},
): Promise<PlanResult> {
  const usage: Record<string, number> = {};
  const step = (p: PlanProgress) => o.onProgress?.(p);
  step({ stage: 'angles', detail: 'Working out which angles to watch' });
  const r1 = await runClaude({
    model: PLANNER_CONFIG.planModel,
    system: PLAN_SYSTEM,
    prompt: `BRIEF\n${brief}`,
    timeoutMs: PLANNER_CONFIG.timeoutMs,
    signal: o.signal,
  });
  add(usage, r1.usage);
  const plan = parsePlan(r1.text, await (o.fips ?? fipsByName)());

  const search = o.search ?? searchCorpus;
  const ccOf = (prompt: string) => plan.countries?.[prompt];
  const run = async (prompt: string, countries = ccOf(prompt)) =>
    (await search(prompt, { days: 15, k: PLANNER_CONFIG.k, countries }))
      .results;
  const best = (rs: SearchHit[]) => rs[0]?.cosine ?? 0;
  const thin = (rs: SearchHit[]) => best(rs) < PLANNER_CONFIG.minBestCosine;

  let found: PlanResult['found'] = [];
  for (const [i, prompt] of plan.prompts.entries()) {
    if (o.signal?.aborted) break;
    step({
      stage: 'headlines',
      detail: prompt,
      done: i,
      total: plan.prompts.length,
    });
    found.push({ prompt, results: await run(prompt) });
  }

  const rewritten: PlanResult['rewritten'] = [];
  const dropped: PlanResult['dropped'] = [];
  const weak = found.filter((f) => thin(f.results));
  if (weak.length) {
    step({
      stage: 'rewrite',
      detail: `${weak.length} angle${weak.length > 1 ? 's' : ''} barely in the news: rephrasing`,
    });
    const r = await runClaude({
      model: PLANNER_CONFIG.planModel,
      system: REWRITE_SYSTEM,
      prompt:
        `BRIEF\n${brief}\n\n` +
        weak
          .map(
            (f, i) =>
              `PROMPT ${i + 1}: ${f.prompt}\nNEAREST HEADLINES:\n` +
              f.results
                .slice(0, PLANNER_CONFIG.hintHeadlines)
                .map((h) => `- ${h.title}`)
                .join('\n'),
          )
          .join('\n\n'),
      timeoutMs: PLANNER_CONFIG.timeoutMs,
      signal: o.signal,
    });
    add(usage, r.usage);
    // an unreadable reply leaves every thin angle unrewritten: they are dropped below
    const list = looseJson(r.text)?.rewrites ?? [];
    const rewrites = Array.isArray(list) ? list : [];
    for (const [i, f] of weak.entries()) {
      const to =
        typeof rewrites[i] === 'string'
          ? rewrites[i]
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, PLANNER_CONFIG.promptChars)
          : '';
      const cc = ccOf(f.prompt);
      const results = to && !o.signal?.aborted ? await run(to, cc) : [];
      if (to && !thin(results)) {
        rewritten.push({ from: f.prompt, to });
        if (cc && plan.countries) {
          delete plan.countries[f.prompt];
          plan.countries[to] = cc;
        }
        f.prompt = to;
        f.results = results;
      } else {
        dropped.push({
          prompt: f.prompt,
          best: Math.max(best(f.results), best(results)),
        });
        f.results = [];
      }
    }
    found = found.filter((f) => f.results.length);
    plan.prompts = found.map((f) => f.prompt);
    for (const d of dropped) delete plan.countries?.[d.prompt];
    if (!plan.prompts.length)
      throw new Error(
        'the news of the last 15 days barely covers any angle of this brief',
      );
  }

  const day = (iso: string) => iso.slice(0, 10);
  const blocks = found.map(
    (f) =>
      `ANGLE: ${f.prompt}\n` +
      (f.results.length
        ? f.results
            .map(
              (h) =>
                `- ${h.title} (${h.source}, ${day(h.published_at)}${h.copies > 1 ? `, ${h.copies} outlets` : ''})`,
            )
            .join('\n')
        : '- (no matching headlines in the last 15 days)'),
  );
  step({
    stage: 'writing',
    detail: `Reading ${found.reduce((n, f) => n + f.results.length, 0)} headlines and writing it up`,
  });
  const r2 = await runClaude({
    model: PLANNER_CONFIG.writeModel,
    system: WRITE_SYSTEM,
    prompt:
      `BRIEF\n${brief}\n\nTODAY ${new Date().toISOString().slice(0, 10)}\n\nHEADLINES FROM THE LAST 15 DAYS, BY ANGLE\n${blocks.join('\n\n')}` +
      (dropped.length
        ? `\n\nDROPPED ANGLES (barely in the news)\n${dropped.map((d) => `- ${d.prompt}`).join('\n')}`
        : ''),
    timeoutMs: PLANNER_CONFIG.timeoutMs,
    signal: o.signal,
  });
  add(usage, r2.usage);
  return { plan, message: r2.text.trim(), found, rewritten, dropped, usage };
}
