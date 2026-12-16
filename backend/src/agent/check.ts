/**
 * The citation check, applied only where it means something. A reply that used no evidence tool
 * and cites nothing is conversation ("hi", "what can you do") and is not checked. A reply that
 * used evidence is held to the shared check (validate.ts) sentence by sentence,
 * with three exemptions the prompt states (prompt.ts):
 *   - one opening line that frames the answer: no digits, no citation
 *   - questions to the user
 *   - the trailing "Gaps:" section (what the data does not show)
 * Exempt text still may not use a number the results do not state.
 */
import { Registry } from './citations';
import { GAPS_HEADING } from './prompt';
import {
  checkText,
  dateParts,
  normalise,
  numberCheck,
  numbersIn,
  renderLinks,
  sentencesOf,
} from './validate';

export interface AnswerCheck {
  /** False when the reply was conversation and nothing was checked. */
  checked: boolean;
  ok: boolean;
  numbersOk: boolean;
  linksOk: boolean;
  problems: string[];
  /** [n] the reply cites, sorted. */
  cited: number[];
}

const GAPS_RE = new RegExp(
  `^\\s*(?:[-*]\\s*)?(?:\\*\\*)?${GAPS_HEADING.replace(':', '')}\\s*:?\\s*(?:\\*\\*)?\\s*:?`,
  'im',
);
const CITE_RE = /\[\d+\]/;

/** Splits a reply into its body and its trailing Gaps section. */
export function splitGaps(text: string): { body: string; gaps: string } {
  const m = GAPS_RE.exec(text);
  if (!m) return { body: text, gaps: '' };
  return {
    body: text.slice(0, m.index),
    gaps: text.slice(m.index + m[0].length).trim(),
  };
}

/** Sentences of a markdown reply, line by line (bullet markers dropped). */
export function replySentences(body: string): string[] {
  return body
    .split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ''))
    .map((l) => normalise(l))
    .filter(Boolean)
    .flatMap((l) => sentencesOf(l));
}

const isQuestion = (s: string) =>
  /\?["')\]]*$/.test(s.replace(/(?:\[\d+\])+/g, '').trim());

export function checkAnswer(i: {
  text: string;
  reg: Registry;
  /** The turn called a tool whose results are evidence. */
  evidence: boolean;
  /** Numbers in the user's message may be repeated. */
  question?: string;
}): AnswerCheck {
  const empty = {
    numbersOk: true,
    linksOk: true,
    problems: [] as string[],
    cited: [] as number[],
  };
  if (!i.evidence && !CITE_RE.test(i.text))
    return { checked: false, ok: true, ...empty };

  const shown = i.reg.sources.filter((s) => i.reg.shown.has(s.n));
  const numbers = new Set([...i.reg.numbers, ...numbersIn(i.question ?? '')]);
  const dates = [...i.reg.dates, ...shown.map((s) => s.date).filter(Boolean)];
  const base = new Set([...numbers, ...dateParts(dates)]);

  const { body, gaps } = splitGaps(i.text);
  const sentences = replySentences(body);
  const exempt: string[] = [];
  const held: string[] = [];
  sentences.forEach((s, k) => {
    const opener = k === 0 && !CITE_RE.test(s) && !/\d/.test(s);
    (opener || isQuestion(s) ? exempt : held).push(s);
  });

  const problems: string[] = [];
  let numbersOk = true;
  let linksOk = true;
  let cited: number[] = [];
  if (held.length) {
    const c = checkText({
      text: held.join(' '),
      sources: shown,
      rowNumbers: numbers,
      dates,
    });
    numbersOk = c.numbersOk;
    linksOk = c.linksOk;
    problems.push(...c.problems);
    cited = c.cited;
  } else if (i.evidence && !gaps) {
    // tools were used but nothing is stated from them and no gap is given
    linksOk = false;
    problems.push(
      `you used the tools but state no cited fact: cite the headlines behind your answer, or say what is missing in a "${GAPS_HEADING}" line`,
    );
  }
  for (const s of [...exempt, ...replySentences(gaps)]) {
    const bad = numberCheck(s.replace(/\[\d+\]/g, ''), base);
    if (bad.length) {
      numbersOk = false;
      problems.push(
        `number ${bad.join(', ')} is not in the results: "${s.slice(0, 80)}"`,
      );
    }
    if (CITE_RE.test(s) && gaps.includes(s)) {
      // citations in Gaps are harmless but must still be real
      for (const m of s.matchAll(/\[(\d+)\]/g))
        if (!i.reg.shown.has(Number(m[1]))) {
          linksOk = false;
          problems.push(`[${m[1]}] is not one of the numbered headlines`);
        }
    }
  }
  return {
    checked: true,
    ok: numbersOk && linksOk,
    numbersOk,
    linksOk,
    problems,
    cited,
  };
}

/** The reply with every [n] a markdown link to its headline. */
export const renderReply = (text: string, reg: Registry) =>
  renderLinks(
    text,
    reg.sources.filter((s) => reg.shown.has(s.n)),
  );
