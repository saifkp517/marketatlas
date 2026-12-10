/**
 * Step 3: the alert. Facts only. Code builds the skeleton (where, when, the traced path,
 * corridors and bypasses straight from the graph); the LLM only writes a title and one or
 * two sentences on what happened, from the sampled headlines. It never states effects,
 * likelihoods or severity: the path is shown as what is connected, not what will happen.
 */
import {
  runClaude,
  type ClaudeCall,
  type ClaudeReply,
} from '../../llm/claude-cli';
import type { ChainGraph } from '../registry';
import type { SeedNode } from './bouncer';
import type { Trace, TracedNode } from './graph-tracer';
import type { Sample } from './sampler';

export const ALERT = { model: 'claude-haiku-5-5', timeoutMs: 60_000 };

export interface Alert {
  title: string;
  what: string;
  where: string[];
  when: string | null;
  sources: { title: string; source: string; url: string; ts: string | null }[];
  upstream: string[];
  downstream: string[];
  corridors: { name: string; route: string; bypasses: string[] }[];
  /** Plain-text alert (logs, harness). */
  text: string;
  model: string | null;
}

const SYSTEM = `You write the headline part of a supply-chain news alert.
Input: 2-3 news headlines about one event and the graph node(s) they name.
Output JSON only: {"title": string, "what": string}
- title: at most 12 words, names the place and the event.
- what: 1-2 sentences saying what the headlines report happened, and where.
Rules: report only what the headlines say. No predictions, no likely effects, no severity,
no advice, no numbers or place names that are not in the headlines (the graph node is context
for you, not a fact to add). If the headlines disagree, say "reports
differ". Do not mention upstream or downstream nodes.`;

type Llm = (c: ClaudeCall) => Promise<ClaudeReply>;

const label = (g: ChainGraph, kind: string) =>
  g.layers
    .find((l) => l.kind === kind)
    ?.label.replace(/s$/, '')
    .toLowerCase() ?? kind;

const list = (g: ChainGraph, ns: TracedNode[], max = 12) => {
  const xs = ns.map((n) => `${n.name} (${label(g, n.kind)})`);
  return xs.length > max
    ? [...xs.slice(0, max), `+${xs.length - max} more`]
    : xs;
};

function parse(text: string): { title: string; what: string } | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { title?: unknown; what?: unknown };
    if (typeof j.title === 'string' && typeof j.what === 'string')
      return { title: j.title.trim(), what: j.what.trim() };
  } catch {
    /* fall through */
  }
  return null;
}

export async function generateAlert(
  g: ChainGraph,
  s: Sample,
  seeds: SeedNode[],
  t: Trace,
  llm: Llm = runClaude,
): Promise<Alert> {
  const where = seeds.map((x) => {
    const n = g.nodes[x.id];
    return n
      ? `${n.name}, ${n.country} (${label(g, n.kind)}${n.major ? ', major' : ''})`
      : x.id;
  });
  const when = s.medianTs ? s.medianTs.toISOString() : null;
  const sources = s.articles.map((a) => ({
    title: a.title,
    source: a.source,
    url: a.url,
    ts: a.ts ? a.ts.toISOString() : null,
  }));

  const prompt = [
    `Graph node(s) named: ${where.join('; ')}`,
    `Event time (median of ${s.clusterSize} articles): ${when ?? 'unknown'}`,
    'Headlines:',
    ...sources.map((a, i) => `${i + 1}. ${a.title} (${a.source})`),
  ].join('\n');

  let title = sources[0]?.title ?? where[0];
  let what = `Reported at ${where.join('; ')}.`;
  let model: string | null = null;
  try {
    const r = await llm({
      model: ALERT.model,
      system: SYSTEM,
      prompt,
      timeoutMs: ALERT.timeoutMs,
    });
    const p = parse(r.text);
    if (p) ({ title, what } = p);
    model = r.model;
  } catch {
    /* LLM down: the code-built alert still stands, with the first headline as title */
  }

  const upstream = list(g, t.upstream);
  const downstream = list(g, t.downstream);
  const corridors = t.corridors.map((c) => ({
    name: c.name,
    route: c.route,
    bypasses: c.bypasses,
  }));
  const text = [
    `⚠ ${title}`,
    what,
    `Where: ${where.join('; ')}`,
    `When: ${when ?? 'unknown'} (median of ${s.clusterSize} articles)`,
    upstream.length ? `Upstream on the graph: ${upstream.join(', ')}` : null,
    downstream.length
      ? `Downstream on the graph: ${downstream.join(', ')}`
      : null,
    ...corridors.map(
      (c) =>
        `Corridor ${c.name}: ${c.route}` +
        (c.bypasses.length
          ? `\n  Bypass options: ${c.bypasses.join('; ')}`
          : ''),
    ),
    'Sources:',
    ...sources.map((a) => `- ${a.title} (${a.source}) ${a.url}`),
  ]
    .filter((x): x is string => x !== null)
    .join('\n');

  return {
    title,
    what,
    where,
    when,
    sources,
    upstream,
    downstream,
    corridors,
    text,
    model,
  };
}
