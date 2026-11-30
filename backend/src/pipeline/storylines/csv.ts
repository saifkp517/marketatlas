/**
 * CSV export: one row per incident story of a project (a live story whose current label is
 * incident). Stories merged into another are not rows of their own; their ids still resolve
 * to the survivor. Ids are permanent, so the file can be joined with earlier exports.
 */
import type { Pool } from 'pg';
import { STORY_ROOTS } from './sql';

export const CSV_COLUMNS = [
  'story_id',
  'storyline_id',
  'first_seen',
  'label',
  'reason',
  'confidence',
  'label_source',
  'model_version',
  'founding_headline',
  'url',
  'article_count',
  'dup_count',
] as const;

/** Quote a field when it holds a comma, quote or line break. */
function cell(v: unknown, formulaSafe = false): string {
  let s = v === null || v === undefined ? '' : String(v);
  // a headline starting with = + - @ would run as a formula in a spreadsheet
  if (formulaSafe && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function incidentsCsv(
  pool: Pick<Pool, 'query'>,
  projectId: string,
): Promise<string> {
  const { rows } = await pool.query(
    `WITH RECURSIVE ${STORY_ROOTS},
     line AS (
       SELECT DISTINCT ON (r.root) r.root, m.storyline_id
         FROM storyline_story m
         JOIN story_root r ON r.id = m.story_id
         JOIN storyline l ON l.id = m.storyline_id
        WHERE m.removed_at IS NULL AND l.merged_into IS NULL
        ORDER BY r.root, l.created_at, l.id)
     SELECT s.id AS story_id, line.storyline_id, s.first_seen, lab.label, lab.reason, lab.confidence,
            lab.source AS label_source, lab.model_version, a.title AS founding_headline, a.url,
            s.article_count, s.dup_count
       FROM stories s
       JOIN story_label_current lab ON lab.story_id = s.id AND lab.label = 'incident'
       LEFT JOIN line ON line.root = s.id
       LEFT JOIN LATERAL (
         SELECT a.title, a.url FROM article a WHERE a.story_id = s.id
          ORDER BY (a.duplicate_of IS NOT NULL), a.ts, a.gkg_record_id LIMIT 1) a ON true
      WHERE s.project_id = $1 AND s.merged_into IS NULL
      ORDER BY s.first_seen, s.id`,
    [projectId],
  );
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows)
    lines.push(
      CSV_COLUMNS.map((c) =>
        cell(
          c === 'first_seen' ? (r.first_seen as Date).toISOString() : r[c],
          c === 'founding_headline',
        ),
      ).join(','),
    );
  return lines.join('\r\n') + '\r\n';
}
