/**
 * READ-ONLY dump of the data collected for storyline design, small enough to paste into a chat.
 * Writes nothing (the connection is read-only) and does not start the worker: it loads only the
 * database client and the story ranking query, never Nest or FetchService.
 *
 *   npx ts-node --transpile-only scripts/storyline-export.ts [projectId]
 *
 * Without a project id it lists the projects and uses the one with the most articles.
 *
 * Sections: row counts; the 15 top stories (headlines, top orgs/persons/places, linked GDELT
 * events, article_count per day from the hourly snapshots); the 20 most frequent "rare-ish"
 * entity pairs across stories (an entity in at least 2 stories but in no more than 20% of
 * them, 12 strongest per story, orgs and persons together); event root-code counts; dropped
 * counts per filter stage with 5 examples. Everything is truncated.
 */
import '../src/env';
import { pool } from '../src/db/client';
import { rankStories } from '../src/pipeline/stories/rank';

const clip = (s: string | null | undefined, n = 80) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const day = (d: Date) => d.toISOString().slice(5, 16).replace('T', ' ');

// CAMEO root codes (GDELT event codebook)
const ROOT: Record<string, string> = {
  '01': 'statement',
  '02': 'appeal',
  '03': 'coop-intent',
  '04': 'consult',
  '05': 'diplo-coop',
  '06': 'material-coop',
  '07': 'aid',
  '08': 'yield',
  '09': 'investigate',
  '10': 'demand',
  '11': 'disapprove',
  '12': 'reject',
  '13': 'threaten',
  '14': 'protest',
  '15': 'force-posture',
  '16': 'reduce-rel',
  '17': 'coerce',
  '18': 'assault',
  '19': 'fight',
  '20': 'mass-violence',
};

type Q = <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[],
) => Promise<T[]>;

async function main() {
  const c = await pool.connect();
  await c.query('SET default_transaction_read_only = on');
  await c.query('SET statement_timeout = 120000');
  const q: Q = async <T>(sql: string, params: unknown[] = []) =>
    (await c.query(sql, params)).rows as T[];
  const out: string[] = [];
  const say = (s = '') => out.push(s);

  try {
    let projectId = process.argv[2];
    if (!projectId) {
      const ps = await q<{ id: string; name: string; n: string }>(
        `SELECT p.id, p.name, (SELECT count(*) FROM article a WHERE a.project_id = p.id) AS n
           FROM project p WHERE p.archived_at IS NULL ORDER BY n DESC`,
      );
      if (!ps.length) throw new Error('no projects');
      say(
        'projects: ' +
          ps
            .map((p) => `${clip(p.name, 30)} ${p.id} (${p.n} articles)`)
            .join(' | '),
      );
      projectId = ps[0].id;
    }
    const [proj] = await q<{ name: string }>(
      `SELECT name FROM project WHERE id = $1`,
      [projectId],
    );
    if (!proj) throw new Error(`no project ${projectId}`);

    // ---------------------------------------------------------------- counts
    const [n] = await q<Record<string, string>>(
      `SELECT
         (SELECT count(*) FROM article WHERE project_id = $1) AS article,
         (SELECT count(*) FROM article WHERE project_id = $1 AND persons IS NOT NULL) AS article_with_persons,
         (SELECT count(*) FROM article WHERE project_id = $1 AND tone IS NOT NULL) AS article_with_tone,
         (SELECT count(*) FROM stories WHERE project_id = $1) AS stories,
         (SELECT count(*) FROM stories WHERE project_id = $1 AND status = 'active') AS stories_active,
         (SELECT count(*) FROM story_snapshot WHERE project_id = $1) AS story_snapshot,
         (SELECT count(*) FROM article_event WHERE project_id = $1) AS article_event,
         (SELECT count(DISTINCT global_event_id) FROM article_event WHERE project_id = $1) AS events_linked,
         (SELECT count(*) FROM gdelt_event) AS gdelt_event_all,
         (SELECT count(*) FROM gdelt_event_pending) AS gdelt_event_pending,
         (SELECT count(*) FROM dropped_article WHERE project_id = $1) AS dropped_article,
         (SELECT count(*) FROM ingest_log WHERE project_id = $1 AND status = 'ok') AS slices_ok`,
      [projectId],
    );
    const [span] = await q<{ a: Date | null; b: Date | null }>(
      `SELECT min(ts) AS a, max(ts) AS b FROM article WHERE project_id = $1`,
      [projectId],
    );
    say(`PROJECT ${clip(proj.name, 40)} ${projectId}`);
    say(
      'COUNTS ' +
        Object.entries(n)
          .map(([k, v]) => `${k}=${v}`)
          .join(' '),
    );
    if (span.a && span.b)
      say(`articles span ${day(span.a)} .. ${day(span.b)} UTC`);

    // ---------------------------------------------------------------- stories
    say();
    say('TOP 15 STORIES (by rank score)');
    const top = await rankStories(pool, projectId, { limit: 15 });
    for (const s of top) {
      say(
        `# ${s.id.slice(0, 8)} score ${s.score.toFixed(2)} ${s.status}: ${s.articleCount} articles (+${s.dupCount} dup), ${s.outletCount} outlets, ${day(s.firstSeen)} .. ${day(s.lastSeen)}`,
      );
      const heads = await q<{ title: string }>(
        `SELECT title FROM (
           SELECT DISTINCT ON (lower(a.title)) a.title, a.embedding <=> s.centroid AS d
             FROM article a JOIN stories s ON s.id = a.story_id
            WHERE a.story_id = $1 AND a.embedding IS NOT NULL
            ORDER BY lower(a.title), d) t
          ORDER BY d LIMIT 5`,
        [s.id],
      );
      for (const h of heads) say(`  - ${clip(h.title, 100)}`);
      for (const [label, col] of [
        ['orgs', 'orgs'],
        ['persons', 'persons'],
        ['places', 'places'],
      ] as const) {
        const ents = await q<{ e: string; n: string }>(
          `SELECT e, count(*) AS n FROM article a, unnest(a.${col}) e
            WHERE a.story_id = $1 AND e <> '' GROUP BY e ORDER BY n DESC, e LIMIT 5`,
          [s.id],
        );
        if (ents.length)
          say(
            `  ${label}: ${ents.map((e) => `${clip(e.e, 28)} ${e.n}`).join('; ')}`,
          );
      }
      const evs = await q<{
        a1: string;
        a2: string;
        r: string;
        g: string | null;
        n: string;
      }>(
        `SELECT coalesce(e.actor1_name, '-') AS a1, coalesce(e.actor2_name, '-') AS a2,
                coalesce(e.event_root_code, '?') AS r, round(avg(e.goldstein)::numeric, 1)::text AS g,
                count(DISTINCT l.article_id) AS n
           FROM article a
           JOIN article_event l ON l.project_id = a.project_id AND l.article_id = a.gkg_record_id
           JOIN gdelt_event e ON e.global_event_id = l.global_event_id
          WHERE a.story_id = $1
          GROUP BY 1, 2, 3 ORDER BY n DESC, a1, a2 LIMIT 5`,
        [s.id],
      );
      if (evs.length)
        say(
          '  events: ' +
            evs
              .map(
                (e) =>
                  `${clip(e.a1, 20)}>${clip(e.a2, 20)} ${e.r}${ROOT[e.r] ? ' ' + ROOT[e.r] : ''} g${e.g ?? '?'} x${e.n}`,
              )
              .join('; '),
        );
      const growth = await q<{ d: string; n: number }>(
        `SELECT to_char(d, 'MM-DD') AS d, n FROM (
           SELECT DISTINCT ON (date(taken_at AT TIME ZONE 'UTC')) date(taken_at AT TIME ZONE 'UTC') AS d,
                  article_count AS n
             FROM story_snapshot WHERE story_id = $1
            ORDER BY date(taken_at AT TIME ZONE 'UTC') DESC, taken_at DESC LIMIT 10) t
          ORDER BY d`,
        [s.id],
      );
      if (growth.length)
        say(
          `  growth/day (last snapshot of day): ${growth.map((g) => `${g.d}:${g.n}`).join(' ')}`,
        );
    }

    // ---------------------------------------------------------------- pairs
    say();
    say(
      'RARE-ISH ENTITY PAIRS (orgs+persons in >=2 stories, <=20% of them; stories sharing both)',
    );
    const pairs = await q<{ e1: string; e2: string; n: string }>(
      `WITH per AS (
         SELECT a.story_id, lower(e) AS e, count(*) AS c
           FROM article a, unnest(a.orgs || coalesce(a.persons, '{}')) e
          WHERE a.project_id = $1 AND a.story_id IS NOT NULL AND e <> ''
          GROUP BY 1, 2),
       tot AS (SELECT count(DISTINCT story_id) AS n FROM per),
       rare AS (SELECT e FROM per GROUP BY e, (SELECT n FROM tot)
                 HAVING count(*) >= 2 AND count(*) <= greatest(3, 0.2 * (SELECT n FROM tot))),
       best AS (
         SELECT story_id, e FROM (
           SELECT p.story_id, p.e, row_number() OVER (PARTITION BY p.story_id ORDER BY p.c DESC, p.e) AS rk
             FROM per p WHERE p.e IN (SELECT e FROM rare)) r
          WHERE rk <= 12)
       SELECT x.e AS e1, y.e AS e2, count(*) AS n
         FROM best x JOIN best y ON y.story_id = x.story_id AND y.e > x.e
        GROUP BY 1, 2 HAVING count(*) >= 2 ORDER BY n DESC, e1, e2 LIMIT 20`,
      [projectId],
    );
    if (!pairs.length) say('(none yet)');
    for (const p of pairs)
      say(`  ${p.n}  ${clip(p.e1, 30)} + ${clip(p.e2, 30)}`);

    // ---------------------------------------------------------------- events
    say();
    say('EVENT ROOT CODES (events linked to this project)');
    const roots = await q<{ r: string | null; n: string }>(
      `SELECT e.event_root_code AS r, count(*) AS n FROM gdelt_event e
        WHERE EXISTS (SELECT 1 FROM article_event l WHERE l.project_id = $1 AND l.global_event_id = e.global_event_id)
        GROUP BY 1 ORDER BY n DESC`,
      [projectId],
    );
    say(
      roots.length
        ? roots
            .map(
              (r) =>
                `${r.r ?? '?'}${r.r && ROOT[r.r] ? ' ' + ROOT[r.r] : ''}=${r.n}`,
            )
            .join(', ')
        : '(none yet)',
    );

    // ---------------------------------------------------------------- dropped
    say();
    say('DROPPED (stages 2-4 samples, last 30 days)');
    const drops = await q<{ stage: string; n: string }>(
      `SELECT stage, count(*) AS n FROM dropped_article WHERE project_id = $1 GROUP BY 1 ORDER BY 1`,
      [projectId],
    );
    if (!drops.length) say('(none yet)');
    for (const d of drops) {
      say(`${d.stage}: ${d.n}`);
      const ex = await q<{ title: string }>(
        `SELECT title FROM dropped_article WHERE project_id = $1 AND stage = $2 ORDER BY slice_ts DESC, gkg_record_id LIMIT 5`,
        [projectId, d.stage],
      );
      for (const e of ex) say(`  - ${clip(e.title, 100)}`);
    }
    console.log(out.join('\n'));
  } finally {
    c.release();
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
