/** The classifier contract. Implementations: jev.ts. Swap by passing another HeadlineClassifier. */

export const LABELS = ['incident', 'commentary'] as const;
export type Label = (typeof LABELS)[number];

export const REASONS = [
  'physical_attack',
  'seizure_detention',
  'official_action',
  'outage_breach',
  'launch_deal',
  'result_outcome',
  'market_reaction',
  'opinion_analysis',
  'feature',
  'preview_speculation',
  'other',
] as const;
export type Reason = (typeof REASONS)[number];

export interface DomainDef {
  version: number;
  domain: string;
  incidentDef: string;
  commentaryDef: string;
}

export interface GdeltEventSummary {
  rootCode: string | null;
  actor1: string | null;
  actor2: string | null;
  place: string | null;
  articles: number;
}

/** One headline (article) to label. */
export interface ClassifierInput {
  headline: string;
  places: string[];
  orgs: string[];
  events: GdeltEventSummary[];
  domain: DomainDef;
}

export interface ClassifierOutput extends CallTrace {
  label: Label;
  reason: Reason;
  confidence: number;
}

/**
 * What the call returned, for the decision log (classifier_decision). Set on an output, or
 * on the Error of an item whose reply could not be used.
 */
export interface CallTrace {
  /** The model's reply as returned; for a batch call, that item's answer. */
  reply?: string;
  /** The model the provider says served the reply. */
  servedModel?: string;
}

/** Attaches a call trace to an error, so a refused reply is still logged. */
export function traced(e: unknown, t: CallTrace): Error & CallTrace {
  const err = e instanceof Error ? e : new Error(String(e));
  return Object.assign(err, t);
}

/**
 * Labels headlines. classify takes a batch (an implementation may send it in one call or one
 * call per item) and returns one result per input, in order: an output or the error for it.
 */
export interface HeadlineClassifier {
  /** Implementation name, stored as article_label.classifier. */
  readonly name: string;
  /** Exact model id, stored as article_label.model_version. */
  readonly modelVersion: string;
  /** Inputs per classify call that suit this implementation. */
  readonly batchSize: number;
  classify(inputs: ClassifierInput[]): Promise<(ClassifierOutput | Error)[]>;
}

/** Validates a model's JSON answer. Throws on anything outside the fixed lists. */
export function parseOutput(raw: unknown): ClassifierOutput {
  const o = (
    typeof raw === 'string' ? JSON.parse(extractJson(raw)) : raw
  ) as Record<string, unknown>;
  const label = String(o?.label ?? '').toLowerCase();
  const reason = String(o?.reason ?? '')
    .toLowerCase()
    .replace(/[\s/-]+/g, '_');
  const confidence = Number(o?.confidence);
  if (!(LABELS as readonly string[]).includes(label))
    throw new Error(`bad label: ${label}`);
  if (!(REASONS as readonly string[]).includes(reason))
    throw new Error(`bad reason: ${reason}`);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)
    throw new Error(`bad confidence: ${String(o?.confidence)}`);
  return { label: label as Label, reason: reason as Reason, confidence };
}

/** The first {...} block of a reply that may wrap JSON in prose or a code fence. */
function extractJson(s: string): string {
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('no JSON object in reply');
  return s.slice(a, b + 1);
}
