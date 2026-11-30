/**
 * The check shared by storyline summaries, daily briefs and agent answers. The model only
 * writes sentences around facts code already has, so its output is held to two rules:
 *
 *   numbers: every number must come from the saved row(s) the caller passes, be part of a
 *            date, or appear in a headline cited in the same sentence
 *   links:   every sentence must carry at least one [n] naming a headline that was given to
 *            the model; code then replaces each [n] with that headline's link
 *
 * A failed check is retried once with the problems fed back (generateChecked); the second
 * result is stored either way, flagged by numbers_ok / links_ok / problems.
 */
import type { ClaudeCall, ClaudeReply } from '../../llm/claude-cli';
import type { Source } from '../../db/schema';

export type Llm = (c: ClaudeCall) => Promise<ClaudeReply>;

/** Numbers in a text; "1,200" is one number, 1200. */
export function numbersIn(text: string): string[] {
  return (text.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) ?? []).map(
    (n) => n.replace(/,/g, ''),
  );
}

/** The numbers of `text` that are not in `allowed`. */
export function numberCheck(text: string, allowed: Set<string>): string[] {
  return [
    ...new Set(
      numbersIn(text).filter(
        (n) => !allowed.has(n) && !allowed.has(String(Number(n))),
      ),
    ),
  ];
}

/** Year, month and day of YYYY-MM-DD dates, as the numbers a sentence may use for them. */
export function dateParts(dates: Iterable<string>): string[] {
  const out: string[] = [];
  for (const d of dates) {
    const [y, m, dd] = d.slice(0, 10).split('-');
    if (y && m && dd) out.push(y, m, dd, String(Number(m)), String(Number(dd)));
  }
  return out;
}

/**
 * One line of text: whitespace collapsed, "[1, 2]" written "[1][2]", and a citation put after
 * the full stop moved before it ("x. [1]" -> "x [1].") so it belongs to its own sentence.
 */
export function normalise(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\[(\d+(?:\s*,\s*\d+)+)\]/g, (_, l: string) =>
      l
        .split(/\s*,\s*/)
        .map((n) => `[${n}]`)
        .join(''),
    )
    .replace(
      /([.!?])\s*((?:\[\d+\]\s*)+)/g,
      (_, p: string, c: string) => ` ${c.replace(/\s+/g, '')}${p} `,
    )
    .replace(/\s+([.!?,;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^(?:\[\d+\]\s*)+/, '') // a reply may not open with a bare citation
    .trim();
}

// A full stop after a single capital ("U.S.", "D.C.") or a title ("Gen.") does not end a sentence.
const SENTENCE_END =
  /(?<=[.!?])(?<!\b[A-Z]\.)(?<!\b(?:Mr|Mrs|Ms|Dr|St|No|Gen|Lt|Col|Sgt|Adm|Capt|Sen|Rep|Gov|vs|Inc|Ltd|Co)\.)\s+(?=\S)/;

export function sentencesOf(normalised: string): string[] {
  return normalised ? normalised.split(SENTENCE_END) : [];
}

const citesIn = (s: string) =>
  [...s.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));

export interface CheckInput {
  text: string;
  /** Headlines the model was given; the only [n] that may appear. */
  sources: Source[];
  /** Numbers of the saved row(s) the text may use (counts, deltas, window sizes). */
  rowNumbers: Iterable<string>;
  /** Dates (YYYY-MM-DD) the text may mention. */
  dates: Iterable<string>;
}

export interface CheckResult {
  /** The normalised text, [n] markers intact. */
  text: string;
  /** The same with every [n] replaced by its headline link (markdown). */
  rendered: string;
  numbersOk: boolean;
  linksOk: boolean;
  badNumbers: string[];
  problems: string[];
  /** The [n] cited, sorted. */
  cited: number[];
}

const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n) + '…' : s);

export function checkText(i: CheckInput): CheckResult {
  const text = normalise(i.text);
  const byN = new Map(i.sources.map((s) => [s.n, s]));
  const base = new Set<string>([...i.rowNumbers, ...dateParts(i.dates)]);
  const problems: string[] = [];
  const badNumbers = new Set<string>();
  const cited = new Set<number>();
  let linksOk = true;
  let numbersOk = true;

  const sentences = sentencesOf(text);
  if (!sentences.length) {
    problems.push('empty text');
    linksOk = numbersOk = false;
  }
  for (const s of sentences) {
    const cites = citesIn(s);
    const valid = cites.filter((n) => byN.has(n));
    for (const n of cites)
      if (!byN.has(n)) {
        linksOk = false;
        problems.push(`[${n}] is not one of the numbered headlines`);
      }
    for (const n of valid) cited.add(n);
    if (!valid.length) {
      linksOk = false;
      problems.push(`sentence without a valid [n] citation: "${clip(s)}"`);
    }
    // numbers: the row, dates, or a headline cited in this very sentence
    const allowed = new Set(base);
    for (const n of valid) {
      const src = byN.get(n)!;
      for (const x of numbersIn(src.title)) allowed.add(x);
      for (const x of dateParts([src.date])) allowed.add(x);
    }
    const bad = numberCheck(s.replace(/\[\d+\]/g, ''), allowed);
    if (bad.length) {
      numbersOk = false;
      for (const b of bad) badNumbers.add(b);
      problems.push(
        `number ${bad.join(', ')} is not in the saved numbers, a date, or a headline cited in the sentence: "${clip(s)}"`,
      );
    }
  }
  return {
    text,
    rendered: renderLinks(text, i.sources),
    numbersOk,
    linksOk,
    badNumbers: [...badNumbers],
    problems,
    cited: [...cited].sort((a, b) => a - b),
  };
}

const safeUrl = (u: string) =>
  u.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');

/** [n] -> [[n]](url) for every numbered headline; unknown [n] stay as written. */
export function renderLinks(text: string, sources: Source[]): string {
  const byN = new Map(sources.map((s) => [s.n, s]));
  return text.replace(/\[(\d+)\]/g, (m, n: string) => {
    const s = byN.get(Number(n));
    return s ? `[[${n}]](${safeUrl(s.url)})` : m;
  });
}

export type Usage = Record<string, number>;

const addUsage = (a: Usage, b?: Usage): Usage => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = (out[k] ?? 0) + v;
  return out;
};

export interface Checked<T> {
  value: T;
  numbersOk: boolean;
  linksOk: boolean;
  problems: string[];
  /** Model calls made: 1, or 2 after a failed check. */
  attempts: number;
  usage: Usage;
  model: string;
}

/**
 * One model call, checked; on failure one more call with the problems fed back. `check` turns
 * the reply into the caller's value and its flags (it reports an unparseable reply as problems
 * with a fallback value). The result of the last call is returned, flagged if it still fails.
 * A CLI error is not retried: it throws.
 */
export async function generateChecked<T>(
  llm: Llm,
  call: ClaudeCall,
  check: (reply: string) => {
    value: T;
    numbersOk: boolean;
    linksOk: boolean;
    problems: string[];
  },
): Promise<Checked<T>> {
  let r = await llm(call);
  let usage = addUsage({}, r.usage);
  let c = check(r.text);
  let attempts = 1;
  if (!(c.numbersOk && c.linksOk)) {
    const retry = await llm({
      ...call,
      prompt: [
        call.prompt,
        '',
        'YOUR PREVIOUS ANSWER:',
        r.text.trim(),
        '',
        'It failed these checks:',
        ...c.problems.map((p) => `- ${p}`),
        'Answer again in the same format and fix every problem.',
      ].join('\n'),
    });
    usage = addUsage(usage, retry.usage);
    r = retry;
    c = check(retry.text);
    attempts = 2;
  }
  return {
    value: c.value,
    numbersOk: c.numbersOk,
    linksOk: c.linksOk,
    problems: c.problems,
    attempts,
    usage,
    model: r.model,
  };
}

/** The rules every prompt states, so summaries, briefs and answers are held to the same words. */
export const WRITING_RULES = [
  'Every sentence must end with one or more [n] citations (before the full stop) naming the numbered headlines that say it (not every headline), for example "... a tanker was seized [2][3]."',
  'A sentence that states a count must cite the headlines behind it.',
  'Use only numbers listed under NUMBERS or written in a headline you cite in that sentence. Write numbers as digits. Do not add, subtract or compare numbers yourself.',
  'Facts only, as the headlines state them: no predictions, no forecasts, no advice, no opinion, nothing the headlines do not say.',
];
