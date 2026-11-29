/**
 * Replays a project's articles through the current story rules without touching its stories:
 * copies the articles (with their stored embeddings) into a temporary draft project, attaches
 * them oldest to newest, prints the biggest stories next to the project's live ones, then
 * deletes the copy. No embedding calls (articles without an embedding are skipped), no fetch:
 * the copy is an unlaunched, paused, archived draft, so the worker ignores it.
 *
 *   npx ts-node --transpile-only scripts/story-replay.ts <project-id>
 *   env: ANCHOR_FLOOR, ATTACH_THRESHOLD, ENTITY_BONUS override the config; TOP (default 15);
 *        KEEP=1 leaves the copy in place for inspection (delete the project by hand after).
 *
 * The nightly merge is not replayed: these are the stories before any merge.
 */
import '../src/env';
import { pool } from '../src/db/client';
import { attachPending } from '../src/pipeline/stories/attach';
import { STORY_CONFIG } from '../src/pipeline/stories/config';

const src = process.argv[2];
if (!src) throw new Error('usage: story-replay.ts <project-id>');
const num = (k: string, d: number) =>
  process.env[k] ? Number(process.env[k]) : d;
const cfg = {
  ...STORY_CONFIG,
  anchorFloor: num('ANCHOR_FLOOR', STORY_CONFIG.anchorFloor),
  attachThreshold: num('ATTACH_THRESHOLD', STORY_CONFIG.attachThreshold),
  entityBonus: num('ENTITY_BONUS', STORY_CONFIG.entityBonus),
};
const TOP = num('TOP', 15);

async function top(projectId: string) {
  const { rows } = await pool.query<{
    article_count: number;
    dup_count: number;
    first_seen: Date;
    last_seen: Date;
    title: string;
  }>(
    `SELECT s.article_count, s.dup_count, s.first_seen, s.last_seen,
            (SELECT title FROM article a WHERE a.story_id = s.id
              ORDER BY COALESCE(a.ts, a.created_at) LIMIT 1) AS title
       FROM stories s WHERE s.project_id = $1
      ORDER BY s.article_count DESC LIMIT $2`,
    [projectId, TOP],
  );
  const { rows: n } = await pool.query<{ stories: number; singletons: number }>(
    `SELECT count(*)::int AS stories, count(*) FILTER (WHERE article_count = 1)::int AS singletons
       FROM stories WHERE project_id = $1`,
    [projectId],
  );
  console.log(`  ${n[0].stories} stories, ${n[0].singletons} singletons`);
  const d = (t: Date) => t.toISOString().slice(5, 10);
  for (const r of rows)
    console.log(
      `  ${String(r.article_count).padStart(4)} (+${r.dup_count} dup) ${d(r.first_seen)}..${d(r.last_seen)}  ${r.title}`,
    );
}

async function main() {
  const { rows: cols } = await pool.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = 'article' AND column_name NOT IN ('project_id', 'story_id')`,
  );
  const list = cols.map((c) => `"${c.column_name}"`).join(', ');

  const { rows: p } = await pool.query<{ id: string }>(
    `INSERT INTO project (organization_id, name, backfill_days, fetch_paused, launched_at, archived_at)
     SELECT organization_id, name || ' (replay)', backfill_days, true, NULL, now()
       FROM project WHERE id = $1 RETURNING id`,
    [src],
  );
  if (!p.length) throw new Error(`no project ${src}`);
  const tmp = p[0].id;
  try {
    const copied = await pool.query(
      `INSERT INTO article (project_id, ${list})
       SELECT $2::uuid, ${list} FROM article
        WHERE project_id = $1 AND embedding IS NOT NULL`,
      [src, tmp],
    );
    console.log(`copied ${copied.rowCount} articles; config`, {
      anchorFloor: cfg.anchorFloor,
      attachThreshold: cfg.attachThreshold,
      entityBonus: cfg.entityBonus,
    });
    const noEmbed = {
      embed: () => Promise.reject(new Error('replay never embeds')),
    };
    const t0 = Date.now();
    const stats = await attachPending(pool, noEmbed as never, tmp, cfg);
    console.log(
      `replayed in ${((Date.now() - t0) / 1000).toFixed(0)}s`,
      stats,
    );

    console.log('\nLIVE stories (old rules, after nightly merges):');
    await top(src);
    console.log('\nREPLAY stories (current rules, no merges):');
    await top(tmp);
  } finally {
    if (process.env.KEEP === '1') console.log(`\nkept replay project ${tmp}`);
    else await pool.query(`DELETE FROM project WHERE id = $1`, [tmp]);
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
