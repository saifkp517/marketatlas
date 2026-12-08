/**
 * The label registry: what every research label means, what it needs, its defaults, and the code
 * that answers it. The backend owns this; Jev only picks a label and fills params. Jev's
 * "Options:" block is generated from here (optionsBlock), so there is one source.
 *
 * Not labels (Jev routing only): CLARIFY, NONE, UNSUPPORTED.
 */
import * as C from './chains';
import * as R from './runners';
import type { Ctx, Input, RunOut } from './shape';
import type { RangeParam } from './window';

export interface LabelDef {
  label: string;
  /** One line for Jev's options. */
  description: string;
  /** time_range: its default, 'required' when it has none, or absent (label has no time range). */
  time?: RangeParam;
  /** The window used when the label takes no time_range (it still needs one to compute). */
  fixedWindow?: RangeParam;
  /** Takes comparison_range (default: the equal window right before). */
  comparison?: boolean;
  /** Required params other than time ranges, with their default when they have one. */
  required?: Record<string, string | undefined>;
  /** Allowed values per param. */
  enums?: Record<string, readonly string[]>;
  /** Optional params the code applies. */
  optional?: string[];
  /** Optional filters from the spec the code cannot apply: asked back to the user. */
  unsupported?: string[];
  run: (c: Ctx, i: Input) => Promise<RunOut>;
}

const L = (d: LabelDef) => d;
const CAT = ['category'];

export const LABELS: LabelDef[] = [
  L({ label: 'A1', description: 'Overview key figures: headlines, unique headlines, copy share, publishers, new incidents, spike hours, each vs the period before', time: '24h', run: R.A1 }),
  L({ label: 'A2', description: 'Unusual activity: hours with spikes or drops in headline volume vs the expected level', time: '24h', unsupported: CAT, run: R.A2 }),
  L({ label: 'A3', description: 'Topic lifecycle: the biggest story topics and whether each is emerging, accelerating, steady, fading or ended', time: '7d', unsupported: CAT, run: R.A3 }),
  L({ label: 'A4', description: 'Event frequency: new incidents, continuing incidents and commentary, by type, vs a comparison period', time: '7d', comparison: true, unsupported: ['category', 'entity', 'location'], run: R.A4 }),
  L({
    label: 'A5',
    description: 'Historical comparison: one metric now vs the period before and the same window 7 and 14 days earlier',
    time: '7d',
    comparison: true,
    required: { metric: 'headlines' },
    enums: { metric: R.METRIC_VALUES },
    unsupported: CAT,
    run: R.A5,
  }),
  L({
    label: 'A6',
    description: 'Structural change: did the mix of topics, entities, event types, places or publishers shift vs the period right before',
    time: '7d',
    comparison: true,
    optional: ['dimension'],
    enums: { dimension: R.DIMENSIONS },
    run: R.A6,
  }),
  L({ label: 'A7', description: 'Geographic concentration: countries and places named most, and which are rising', time: '7d', optional: ['location'], unsupported: CAT, run: R.A7 }),
  L({ label: 'A8', description: 'Entity network: organisations, people and places named most, and which appear together', time: '7d', optional: ['entity'], unsupported: CAT, run: R.A8 }),
  L({
    label: 'A9',
    description: 'Source intelligence: publishers by volume, who reports first, how far behind, or near-copy share',
    time: '7d',
    required: { source_metric: 'volume' },
    enums: { source_metric: R.SOURCE_METRICS },
    optional: ['source'],
    unsupported: CAT,
    run: R.A9,
  }),
  L({
    label: 'A10',
    description: 'Narrative divergence: how the mix of coverage types differs by publisher or by publisher country',
    time: '7d',
    required: { source_grouping: 'publisher country' },
    enums: { source_grouping: ['publisher', 'publisher country'] },
    optional: ['source'],
    unsupported: CAT,
    run: R.A10,
  }),
  L({ label: 'B1', description: 'This moment: active and emerging stories, ended stories, the top story’s share of the last 24h', fixedWindow: '7d', run: R.B1 }),
  L({ label: 'B2', description: 'Story lifecycle: the top stories’ headlines over time, phase, first and last headline', time: '7d', unsupported: ['entity', 'location', 'category'], run: R.B2 }),
  L({ label: 'B3', description: 'Momentum: active stories ranked by last-24h headlines, with growth and quadrant (dominant, cooling, emerging, fading)', fixedWindow: '7d', unsupported: ['entity', 'location', 'category'], run: R.B3 }),
  L({ label: 'B4', description: 'Attention displacement: each top story’s share of all headlines over time and who leads now', time: '7d', optional: ['story_id'], run: R.B4 }),
  L({ label: 'B5', description: 'Lifespans: how long stories stayed active, first to last headline, and how long since the last one', time: '30d', optional: ['story_id'], unsupported: CAT, run: R.B5 }),
  L({ label: 'B6', description: 'Similarity network: which stories are close in content to each other', fixedWindow: '7d', optional: ['story_id'], run: R.B6 }),
  L({ label: 'B7', description: 'Survival: the typical (median) story lifetime and the share still active after N hours', fixedWindow: '30d', unsupported: CAT, run: R.B7 }),
  L({ label: 'B8', description: 'Source coverage: which publishers covered each of the busiest stories', time: '7d', optional: ['source'], run: R.B8 }),
  L({ label: 'B9', description: 'Lead–lag between stories: not available, returns why', fixedWindow: '30d', run: R.B9 }),
  L({
    label: 'C_story_chart',
    description: 'One story: its properties and coverage volume; measures add velocity, acceleration, novelty, drift, coherence',
    required: { story_id: undefined },
    optional: ['time_range', 'measures'],
    enums: { measures: R.MEASURES },
    run: R.C_story_chart,
  }),
  L({ label: 'C_timeline', description: 'One story: its developments (new information) in order', required: { story_id: undefined }, optional: ['after_timestamp'], run: R.C_timeline }),
  L({ label: 'C_similar_stories', description: 'One story: other stories most similar to it, earlier, concurrent or later', required: { story_id: undefined }, run: R.C_similar_stories }),
  L({
    label: 'C_evidence_lists',
    description: 'One story: its publishers, entities and headlines (filter by source, entity or location)',
    required: { story_id: undefined },
    optional: ['source', 'entity', 'location'],
    run: R.C_evidence_lists,
  }),
  L({ label: 'CHAIN_last_days', description: 'What happened lately: top 5 stories by momentum, their lifecycle, 3 headlines each', time: '3d', unsupported: ['entity', 'location', 'category'], run: C.CHAIN_last_days }),
  L({
    label: 'CHAIN_escalation',
    description: 'Is it escalating: incidents, volume, geography and structure vs a comparison, one flag each, plus incident headlines',
    time: '7d',
    comparison: true,
    unsupported: ['entity', 'location', 'category'],
    run: C.CHAIN_escalation,
  }),
  L({ label: 'CHAIN_unusual_today', description: 'Anything unusual today: spikes and drops so far today and the stories behind the top spike', time: 'today', unsupported: CAT, run: C.CHAIN_unusual_today }),
  L({ label: 'CHAIN_story_default', description: 'Tell me about this story: properties, timeline, coverage and novelty (+ drift when it looks mixed)', required: { story_id: undefined }, run: C.CHAIN_story_default }),
  L({ label: 'CHAIN_story_died', description: 'Did this story die down: hours since the last headline, acceleration, its lifespan vs the typical one', required: { story_id: undefined }, run: C.CHAIN_story_died }),
  L({ label: 'CHAIN_credible', description: 'Who reported this story: publisher count, near-copy share, 5 headlines from different publishers', required: { story_id: undefined }, optional: ['claim'], run: C.CHAIN_credible }),
  L({
    label: 'CHAIN_sources_differ',
    description: 'How do sources differ: the top 8 publishers’ coverage mix, timing and example headlines',
    time: '7d',
    optional: ['story_id', 'source'],
    unsupported: CAT,
    run: C.CHAIN_sources_differ,
  }),
];

export const REGISTRY = new Map(LABELS.map((d) => [d.label, d]));

const DEFAULT_TEXT: Record<string, string> = { '24h': 'last 24h', '3d': 'last 3 days', '7d': 'last 7 days', '14d': 'last 14 days', '30d': 'last 30 days', all: 'all time', today: 'today so far' };

/** Jev's "Options:" block, one line per label, generated from the registry. */
export function optionsBlock(): string {
  return LABELS.map((d) => {
    const needs: string[] = [];
    if (d.time) needs.push(`time_range (default ${typeof d.time === 'string' ? DEFAULT_TEXT[d.time] : 'given'})`);
    if (d.comparison) needs.push('comparison_range (default the equal period right before)');
    for (const [k, v] of Object.entries(d.required ?? {})) {
      const vals = d.enums?.[k] ? ` [${d.enums[k].join(' | ')}]` : '';
      needs.push(v ? `${k}${vals} (default ${v})` : `${k}${vals}`);
    }
    const opt = (d.optional ?? []).map((k) => (d.enums?.[k] ? `${k} [${d.enums[k].join(' | ')}]` : k));
    return `${d.label}: ${d.description}. Needs: ${needs.join(', ') || 'nothing'}.${opt.length ? ` Optional: ${opt.join(', ')}.` : ''}`;
  }).join('\n');
}
