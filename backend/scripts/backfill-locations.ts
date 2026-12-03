/**
 * Fills article.locations for rows saved before the column existed, by re-reading their GDELT
 * GKG files. Articles of incident stories go first (the map needs them), then the rest.
 *
 *   npx ts-node scripts/backfill-locations.ts [projectId] [--incidents-only]
 */
import 'dotenv/config';
import { Pool } from 'pg';
import { parseLine } from '../src/pipeline/classify/classify';
import { articleLocations } from '../src/pipeline/fetch/extract';
import { gkgUrl } from '../src/pipeline/fetch/gdelt';
import { openLines } from '../src/pipeline/fetch/stream';

async function main() {
  const projectId = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const onlyIncidents = process.argv.includes('--incidents-only');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });

  const { rows } = await pool.query<{
    file_stamp: string;
    ids: string[];
    incident: boolean;
  }>(
    `SELECT a.file_stamp, array_agg(a.gkg_record_id) AS ids,
            bool_or(EXISTS (SELECT 1 FROM story_label_current l
                             WHERE l.story_id = a.story_id AND l.label = 'incident')) AS incident
       FROM article a
      WHERE a.locations IS NULL AND ($1::uuid IS NULL OR a.project_id = $1)
      GROUP BY a.file_stamp
      ORDER BY incident DESC, a.file_stamp DESC`,
    [projectId ?? null],
  );
  const todo = onlyIncidents ? rows.filter((r) => r.incident) : rows;
  console.log(`${todo.length} files to read`);

  let done = 0;
  let filled = 0;
  for (const r of todo) {
    const want = new Set(r.ids);
    const lines = await openLines(gkgUrl(r.file_stamp)).catch(() => null);
    if (lines)
      for await (const line of lines) {
        const id = line.slice(0, line.indexOf('\t'));
        if (!want.has(id)) continue;
        const rec = parseLine(line);
        if (!rec) continue;
        const res = await pool.query(
          `UPDATE article SET locations = $2 WHERE gkg_record_id = $1 AND locations IS NULL`,
          [id, JSON.stringify(articleLocations(rec.locations))],
        );
        filled += res.rowCount ?? 0;
        want.delete(id);
        if (!want.size) break;
      }
    done++;
    if (done % 20 === 0 || done === todo.length)
      console.log(`${done}/${todo.length} files, ${filled} articles filled`);
  }
  await pool.end();
}

void main();
