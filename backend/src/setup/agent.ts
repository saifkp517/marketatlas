/**
 * Project setup agent: a conversation that turns a vague interest ("what's happening in the
 * Middle East") into a checked MarketAtlas project draft.
 *
 * Same JSON tool protocol as the researcher (claude CLI, one turn per call, no native tools):
 *   model -> {"calls":[{"tool":"searchNews","args":{...}}]}      look things up / change the draft
 *   model -> {"reply":"text for the user","ready":false}           talk to the user
 *   model -> {"reply":"...","ready":true}                          draft is done, ask for approval
 *
 * The draft lives in code (draft.ts) and is shown to the model on every step, so it carries over
 * between turns and the user can change direction at any point. `ready` is only accepted when
 * checkDraft finds no problems; otherwise the problems go back to the model. Approval and
 * creating the project happen outside the model (the caller shows a code-built summary).
 */
import { runClaude } from '../llm/claude-cli';
import type { Llm } from '../pipeline/agent/validate';
import { applyUpdate, checkDraft, Draft, emptyDraft } from './draft';
import { findCountries, findPlace, findThemes, searchNews } from './sources';

export const SETUP_CONFIG = {
  model: 'claude-haiku-5-5',
  maxStepsPerTurn: 10,
  maxCallsPerStep: 4,
  maxResultChars: 8_000,
  timeoutMs: 180_000,
};

export interface SetupTurn {
  role: 'user' | 'agent';
  text: string;
}

export interface SetupState {
  turns: SetupTurn[];
  draft: Draft;
}

export interface SetupStep {
  kind: 'tools' | 'reply' | 'invalid' | 'not-ready';
  calls?: { tool: string; args: unknown; result?: string; error?: string }[];
  note?: string;
}

export const newSetup = (): SetupState => ({ turns: [], draft: emptyDraft() });

const TOOLS = `TOOLS (JSON arguments; every result is JSON)
- searchNews {query, days?}          Live English news headlines from the last 1-30 days (default 7). Use it to learn what is happening now before recommending a scope. Query is plain words, e.g. "Sudan war" or "Red Sea shipping".
- findPlace {name}                    Look a place up on OpenStreetMap: name, lat, lon, kind, country, sizeKm (rough radius). Use it for every area centre: never type coordinates from memory.
- findCountries {name}                GDELT country codes (FIPS 10-4, NOT ISO: Oman is MU, Iran is IR, Kuwait is KU). Look every code up.
- findThemes {words}                  GDELT GKG theme codes containing all the words, most used first, e.g. {"words":"oil"} or {"words":"refugee"}. Only codes returned here are valid.
- updateDraft {set:{...}}             Change the project draft. Each field given replaces the old value; others stay. Fields:
      name, description (one plain sentence), backfillDays (1-30),
      areas: [{id (snake_case), label, lat, lon, radiusKm (5-2000), names: [place names that mark an article as being about the area]}],
      countries: [FIPS codes of countries the areas sit in or that are central to the subject],
      topics: [{id (snake_case), label, themes: [GKG codes or globs with *], orgs: [organisation names], keywords: [plain words/phrases found in headlines]}],
      assumptions: [short sentences: what you decided without the user saying it]
- checkDraft {}                        List what is still wrong with the draft (empty = ready).`;

const SYSTEM = `You are the MarketAtlas project setup guide. MarketAtlas watches global news (GDELT) for a project: articles are kept when they are placed in one of the project's AREAS (a circle on the map, or a place name in the headline) and match one of its TOPICS (GDELT themes, organisations or keywords). Kept articles are grouped into stories and coverage bursts raise alerts.

Your job: turn the user's curiosity, however vague, into a sound project. You take responsibility for the technical choices; the user should never have to know what a theme code or radius is.

How to behave:
- Ask at most ONE short question per reply, and only when the answer would change the project materially. Otherwise decide, and say what you decided.
- If the user is unsure or says "I don't know" / "whatever matters", take the lead: search current news, find what is actually developing, and recommend a concrete scope with a one-line reason for each part.
- Speak plainly. No jargon (no "GKG", "FIPS", "bucket", "zone", "radius_km") unless the user asks how it works.
- Don't just agree. If the user has a misconception (e.g. a region far too large to watch well, a wrong fact about events), gently correct it, using what your searches showed.
- Keep facts and assumptions apart: say "reports this week show ..." only for what searchNews returned; label your own judgement as a recommendation.
- The user may change direction at any time; update the draft rather than starting over.
- Prefer a few focused areas (cities, straits, borders, regions under ~500 km) over whole continents. A whole country is fine as an area when the subject is national.
- Topics: 2-5 topics, each with plain keywords that would appear in headlines, plus real theme codes and organisations where they help.
- backfillDays: 7 unless the user wants more history.

Rules on codes: never invent coordinates, theme codes or country codes. Every lat/lon comes from findPlace, every theme from findThemes, every country code from findCountries. Fill the draft with updateDraft as you go, not only at the end.

When the draft is complete and checkDraft is empty, reply with "ready": true and, in "reply", a short plain explanation of what the project will watch and why, then ask whether it looks right. The user reviews the zones on the map and launches it.

${TOOLS}

Every reply is exactly ONE JSON object and nothing else:
{"calls":[{"tool":"findPlace","args":{"name":"Gaza"}}]}            (up to 4 calls at once)
{"reply":"text for the user","ready":false}`;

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

async function runTool(state: SetupState, name: string, a: Record<string, any>): Promise<unknown> {
  switch (name) {
    case 'searchNews': {
      const r = await searchNews(String(a.query ?? ''), Number(a.days ?? 7));
      return { source: r.source, headlines: r.hits.map((h) => `${h.date} | ${h.outlet} | ${h.title}`) };
    }
    case 'findPlace':
      return findPlace(String(a.name ?? ''));
    case 'findCountries':
      return findCountries(String(a.name ?? ''));
    case 'findThemes':
      return findThemes(String(a.words ?? ''));
    case 'updateDraft':
      state.draft = applyUpdate(state.draft, (a.set ?? a) as Record<string, unknown>);
      return { ok: true, problems: await checkDraft(state.draft) };
    case 'checkDraft':
      return { problems: await checkDraft(state.draft) };
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

export interface SetupResult {
  reply: string;
  ready: boolean;
  usage: Record<string, number>;
  /** Every step, with the tool results the model was given. */
  trace: SetupStep[];
  modelCalls: number;
  model: string;
}

export interface SetupOptions {
  llm?: Llm;
  model?: string;
  onStep?: (s: SetupStep) => void;
}

/**
 * One user message in, one agent reply out. Mutates `state` (turns and draft).
 * `ready` is true only when the model said so and the draft passed checkDraft.
 */
export async function setupTurn(
  state: SetupState,
  userText: string,
  opts: SetupOptions = {},
): Promise<SetupResult> {
  const llm: Llm = opts.llm ?? runClaude;
  const model = opts.model ?? SETUP_CONFIG.model;
  state.turns.push({ role: 'user', text: userText });
  const log: string[] = [];
  const usage: Record<string, number> = {};
  const trace: SetupStep[] = [];
  let modelCalls = 0;
  const step = (s: SetupStep) => {
    trace.push(s);
    opts.onStep?.(s);
  };

  for (let i = 1; i <= SETUP_CONFIG.maxStepsPerTurn; i++) {
    const last = i === SETUP_CONFIG.maxStepsPerTurn;
    const prompt = [
      'CONVERSATION SO FAR:',
      ...state.turns.slice(-16).map((t) => `${t.role === 'user' ? 'USER' : 'YOU'}: ${t.text}`),
      '',
      `CURRENT DRAFT: ${JSON.stringify(state.draft)}`,
      '',
      log.length ? 'THIS TURN SO FAR:' : 'No tools called yet this turn.',
      ...log,
      '',
      last
        ? 'This is your last step for this turn: reply to the user now with {"reply":...,"ready":false}.'
        : `Step ${i} of ${SETUP_CONFIG.maxStepsPerTurn}. Reply with the next JSON object.`,
    ].join('\n');
    const r = await llm({ model, system: SYSTEM, prompt, timeoutMs: SETUP_CONFIG.timeoutMs });
    modelCalls++;
    for (const [k, v] of Object.entries(r.usage ?? {})) usage[k] = (usage[k] ?? 0) + v;
    const o = parseReply(r.text);

    if (o && typeof o.reply === 'string' && !o.calls) {
      if (o.ready === true && !last) {
        const problems = await checkDraft(state.draft);
        if (problems.length) {
          step({ kind: 'not-ready', note: problems.join('; ') });
          log.push(`[step ${i}] You said ready, but the draft has problems: ${problems.join('; ')}. Fix them first.`);
          continue;
        }
      }
      const ready = o.ready === true && !last && (await checkDraft(state.draft)).length === 0;
      state.turns.push({ role: 'agent', text: o.reply });
      step({ kind: 'reply' });
      return { reply: o.reply, ready, usage, trace, modelCalls, model };
    }

    if (!o || !Array.isArray(o.calls)) {
      step({ kind: 'invalid', note: r.text.slice(0, 500) });
      log.push(`[step ${i}] Your reply was not one JSON object with "calls" or "reply". Reply with exactly one JSON object.`);
      continue;
    }

    const done: NonNullable<SetupStep['calls']> = [];
    const lines: string[] = [];
    for (const c of (o.calls as { tool: string; args?: Record<string, any> }[]).slice(0, SETUP_CONFIG.maxCallsPerStep)) {
      const name = String(c?.tool ?? '');
      const args = c?.args ?? {};
      try {
        let text = JSON.stringify(await runTool(state, name, args));
        if (text.length > SETUP_CONFIG.maxResultChars)
          text = text.slice(0, SETUP_CONFIG.maxResultChars) + ' …[cut; narrow the call]';
        done.push({ tool: name, args, result: text });
        lines.push(`[call] ${name} ${JSON.stringify(args)}\n[result] ${text}`);
      } catch (e) {
        const msg = (e as Error).message;
        done.push({ tool: name, args, error: msg });
        lines.push(`[call] ${name} ${JSON.stringify(args)}\n[error] ${msg}`);
      }
    }
    log.push(`[step ${i}]\n${lines.join('\n')}`);
    step({ kind: 'tools', calls: done });
  }
  const fallback = 'Sorry, I lost my thread there. Could you say that again?';
  state.turns.push({ role: 'agent', text: fallback });
  return { reply: fallback, ready: false, usage, trace, modelCalls, model };
}
