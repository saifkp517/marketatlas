/**
 * The time window of a search question, read by code (no LLM). Returns the number of days to
 * look back (1..maxDays, default maxDays) and the topic: the question without the date phrase.
 * Pure: `now` and `maxDays` (the corpus size, CORPUS_DAYS) are passed in.
 *
 *   last/past N days | last/past N hours (rounded up to days) | last/past N weeks
 *   today | yesterday | this week (since Monday) | last/past week (7 days)
 *   since <weekday> | since <date> ("since Dec 5", "since 5 December", "since 2026-12-05")
 */
import { DEFAULT_DAYS } from './config.ts';

const DAY = 86_400_000;

export type Window =
  { ok: true; days: number; topic: string } | { ok: false; error: string };

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const MONTHS =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

/** Whole UTC days from `d` to `now`, counting today: today = 1, yesterday = 2. */
const daysSince = (d: Date, now: Date) =>
  Math.floor(
    (Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())) /
      DAY,
  ) + 1;

function parseDate(s: string, now: Date): Date | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (iso) return new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3]));
  const m =
    new RegExp(`^(${MONTHS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?$`, 'i').exec(
      s,
    ) ??
    new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})\\.?$`, 'i').exec(s);
  if (!m) return null;
  const [mon, day] = /^\d/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]];
  const mi = MONTHS.split('|').findIndex((p) =>
    new RegExp(`^(?:${p})$`, 'i').test(mon),
  );
  let d = new Date(Date.UTC(now.getUTCFullYear(), mi, +day));
  if (d > now) d = new Date(Date.UTC(now.getUTCFullYear() - 1, mi, +day));
  return d;
}

interface Rule {
  re: RegExp;
  days: (m: RegExpExecArray, now: Date) => number | null;
}

const RULES: Rule[] = [
  {
    re: /\b(?:in\s+|over\s+|during\s+)?(?:the\s+)?(?:last|past)\s+(\d+)\s+hours?\b/i,
    days: (m) => Math.ceil(+m[1] / 24),
  },
  {
    re: /\b(?:in\s+|over\s+|during\s+)?(?:the\s+)?(?:last|past)\s+(\d+)\s+days?\b/i,
    days: (m) => +m[1],
  },
  {
    re: /\b(?:in\s+|over\s+|during\s+)?(?:the\s+)?(?:last|past)\s+(\d+)\s+weeks?\b/i,
    days: (m) => +m[1] * 7,
  },
  {
    re: /\b(?:in\s+|over\s+|during\s+)?(?:the\s+)?(?:last|past)\s+week\b/i,
    days: () => 7,
  },
  {
    re: /\b(?:during\s+|in\s+)?this\s+week\b/i,
    days: (_m, now) => ((now.getUTCDay() + 6) % 7) + 1, // Monday = 1
  },
  { re: /\btoday\b/i, days: () => 1 },
  { re: /\byesterday\b/i, days: () => 2 },
  {
    re: new RegExp(`\\bsince\\s+(?:last\\s+)?(${WEEKDAYS.join('|')})\\b`, 'i'),
    days: (m, now) => {
      const want = WEEKDAYS.indexOf(m[1].toLowerCase());
      return ((now.getUTCDay() - want + 7) % 7) + 1;
    },
  },
  {
    re: new RegExp(
      `\\bsince\\s+(\\d{4}-\\d{2}-\\d{2}|(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?)(?=\\W|$)`,
      'i',
    ),
    days: (m, now) => {
      const d = parseDate(m[1], now);
      return d ? daysSince(d, now) : null;
    },
  },
];

export function parseWindow(
  question: string,
  now = new Date(),
  maxDays = DEFAULT_DAYS,
): Window {
  let days = maxDays;
  let topic = question;
  for (const r of RULES) {
    const m = r.re.exec(question);
    if (!m) continue;
    const d = r.days(m, now);
    if (d === null) continue;
    days = d;
    topic =
      question.slice(0, m.index) + ' ' + question.slice(m.index + m[0].length);
    break;
  }
  days = Math.min(maxDays, Math.max(1, Math.round(days)));
  topic = topic
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:?!-]+|[\s,.;:?!-]+$/g, '')
    .trim();
  if (!topic) return { ok: false, error: 'What should I search for?' };
  return { ok: true, days, topic };
}
