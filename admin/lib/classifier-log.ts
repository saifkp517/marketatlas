import "server-only";
import { q } from "@/lib/db";

// The incident/commentary classifier's decisions, newest first (classifier_decision, written by
// backend/src/pipeline/labels/labeler.ts from 2026-12-11 on): one row per headline sent, with
// what the model was shown, what it answered, or why the answer was refused.

export const FILTERS = ["all", "incident", "commentary", "low", "failed"] as const;
export type Filter = (typeof FILTERS)[number];

// Below this a label does not make its story an incident (LABEL_CONFIG.storyIncidentMin).
export const LOW_CONFIDENCE = 0.7;

export type Decision = {
  id: string;
  at: string;
  project: string | null;
  articles: number;
  classifier: string;
  modelVersion: string | null;
  servedModel: string | null;
  headline: string;
  prompt: string;
  label: "incident" | "commentary" | null;
  reason: string | null;
  confidence: number | null;
  reply: string | null;
  error: string | null;
  latencyMs: number | null;
};

export type Counts = { total: number; incident: number; commentary: number; low: number; failed: number };

const where = (o: { filter: Filter; classifier?: string }, params: unknown[]) => {
  const w: string[] = [];
  if (o.classifier) {
    params.push(o.classifier);
    w.push(`d.classifier = $${params.length}`);
  }
  if (o.filter === "incident" || o.filter === "commentary") {
    params.push(o.filter);
    w.push(`d.label = $${params.length}`);
  }
  if (o.filter === "low") w.push(`d.error IS NULL AND d.confidence < ${LOW_CONFIDENCE}`);
  if (o.filter === "failed") w.push(`d.error IS NOT NULL`);
  return w.length ? `WHERE ${w.join(" AND ")}` : "";
};

export async function getDecisions(o: { filter: Filter; classifier?: string; limit?: number }): Promise<Decision[]> {
  const params: unknown[] = [];
  const w = where(o, params);
  params.push(o.limit ?? 100);
  const rows = await q(
    `SELECT d.id, d.created_at, p.name AS project, d.articles, d.classifier, d.model_version, d.served_model,
            d.headline, d.prompt, d.label, d.reason, d.confidence, d.reply, d.error, d.latency_ms
       FROM classifier_decision d
       LEFT JOIN project p ON p.id = d.project_id
       ${w}
      ORDER BY d.created_at DESC
      LIMIT $${params.length}`,
    params,
  );
  return rows.map((r) => ({
    id: String(r.id),
    at: (r.created_at as Date).toISOString(),
    project: (r.project as string | null) ?? null,
    articles: Number(r.articles),
    classifier: String(r.classifier),
    modelVersion: (r.model_version as string | null) ?? null,
    servedModel: (r.served_model as string | null) ?? null,
    headline: String(r.headline),
    prompt: String(r.prompt),
    label: (r.label as Decision["label"]) ?? null,
    reason: (r.reason as string | null) ?? null,
    confidence: r.confidence === null ? null : Number(r.confidence),
    reply: (r.reply as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
  }));
}

/** Counts over the last 7 days, per classifier when one is chosen. */
export async function getCounts(classifier?: string): Promise<Counts> {
  const params: unknown[] = [];
  const w = classifier ? (params.push(classifier), `AND classifier = $1`) : "";
  const [r] = await q(
    `SELECT count(*) AS total,
            count(*) FILTER (WHERE label = 'incident') AS incident,
            count(*) FILTER (WHERE label = 'commentary') AS commentary,
            count(*) FILTER (WHERE error IS NULL AND confidence < ${LOW_CONFIDENCE}) AS low,
            count(*) FILTER (WHERE error IS NOT NULL) AS failed
       FROM classifier_decision
      WHERE created_at > now() - interval '7 days' ${w}`,
    params,
  );
  return {
    total: Number(r.total),
    incident: Number(r.incident),
    commentary: Number(r.commentary),
    low: Number(r.low),
    failed: Number(r.failed),
  };
}

export async function getClassifiers(): Promise<string[]> {
  const rows = await q(`SELECT DISTINCT classifier FROM classifier_decision ORDER BY classifier`);
  return rows.map((r) => String(r.classifier));
}
