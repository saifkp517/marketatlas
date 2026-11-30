/**
 * The escalation rule, in code. Parameters live in escalation_rule (append-only versions);
 * each storyline_day row records the version that produced it.
 *
 * v1: escalating = n7 >= minIncidents7d and n7 >= ratio x baseline weekly rate, where the
 * baseline is the incidents of the baselineWeeks weeks before the last 7 days, per week.
 * With a baseline under minBaselineWeekly the storyline is "new", not "escalating"
 * (otherwise 3 incidents after a quiet month always count as 2x of ~0).
 */
import type { Pool } from 'pg';

export interface EscalationParams {
  minIncidents7d: number;
  ratio: number;
  baselineWeeks: number;
  minBaselineWeekly: number;
}

export interface EscalationRule {
  version: number;
  params: EscalationParams;
}

export type Trend = 'escalating' | 'new' | 'steady';

export function evaluate(
  n7: number,
  baselineWeekly: number,
  p: EscalationParams,
): Trend {
  if (n7 < p.minIncidents7d) return 'steady';
  if (baselineWeekly < p.minBaselineWeekly) return 'new';
  return n7 >= p.ratio * baselineWeekly ? 'escalating' : 'steady';
}

export async function currentRule(
  pool: Pick<Pool, 'query'>,
): Promise<EscalationRule> {
  const { rows } = await pool.query(
    `SELECT version, params FROM escalation_rule ORDER BY version DESC LIMIT 1`,
  );
  if (!rows.length) throw new Error('no escalation_rule row');
  return {
    version: rows[0].version,
    params: rows[0].params as EscalationParams,
  };
}
