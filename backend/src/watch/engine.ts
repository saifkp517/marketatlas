/**
 * Live watch engine. Every post of a followed account goes through:
 *   1 prefilter -> 2 dedup -> 3 cluster -> 4 independence gate   (cluster.ts, in memory)
 *   5 Haiku match check -> 6 watch_alert + Discord               (here)
 * Precision over speed: one alert per cluster, only when the LLM says the posts confirm it.
 * Alerts state what happened with links, never advice.
 */
import { Logger } from '@nestjs/common';
import { pool } from '../db/client';
import { runClaude } from '../llm/claude-cli';
import { sendDiscord, webhookFor } from '../pipeline/bursts/discord';
import { defaultEmbedder, Embedder } from '../pipeline/stories/embedder';
import { fromSql, normalize, toSql } from '../pipeline/stories/vectors';
import { WatchClusters, WatchRules, WCluster, WPost } from './cluster';
import { WATCH_CONFIG } from './config';
import { JetPost } from './jetstream';

interface LiveWatch {
  id: string;
  name: string;
  condition: string;
  webhook: string | null;
  handles: Map<string, string>;
  state: WatchClusters;
}

export interface MatchVerdict {
  match: boolean;
  stance: 'confirms' | 'denies' | 'speculates' | 'unrelated';
  summary: string;
  reason: string;
  quotes: string[];
}

/** Embedding text as stored by pgvector comes back as a string. */
const vec = (s: string) => fromSql(s);

export async function loadRules(watchId: string): Promise<WatchRules> {
  const w = (
    await pool.query<{
      keywords: string[];
      threshold: number;
      min_accounts: number;
      window_minutes: number;
    }>(
      `SELECT keywords, threshold, min_accounts, window_minutes FROM watch WHERE id = $1`,
      [watchId],
    )
  ).rows[0];
  const ex = await pool.query<{ kind: string; embedding: string }>(
    `SELECT kind, embedding::text FROM watch_example WHERE watch_id = $1`,
    [watchId],
  );
  return {
    keywords: w.keywords,
    threshold: w.threshold,
    minAccounts: w.min_accounts,
    windowMinutes: w.window_minutes,
    examples: ex.rows
      .filter((r) => r.kind === 'example')
      .map((r) => vec(r.embedding)),
    negatives: ex.rows
      .filter((r) => r.kind === 'negative')
      .map((r) => vec(r.embedding)),
  };
}

/** Step 5: does this cluster confirm the watch condition? Haiku, short timeout, JSON out. */
export async function matchCheck(
  condition: string,
  posts: WPost[],
): Promise<MatchVerdict> {
  const list = [...posts]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, WATCH_CONFIG.llmMaxPosts)
    .map(
      (p, i) =>
        `${i + 1}. @${p.handle} (${p.at.toISOString()}): ${p.text.replace(/\s+/g, ' ')}`,
    )
    .join('\n');
  const reply = await runClaude({
    model: WATCH_CONFIG.llmModel,
    timeoutMs: WATCH_CONFIG.llmTimeoutMs,
    system:
      'You check whether social media posts report that a specific event has happened. ' +
      'Be strict: rumours, questions, predictions, jokes and old news are not confirmation. ' +
      'Reply with JSON only: {"match": boolean, "stance": "confirms"|"denies"|"speculates"|"unrelated", ' +
      '"summary": one factual sentence of what happened (no advice, no predictions), ' +
      '"reason": short why, "quotes": [up to 3 exact short quotes from the posts]}',
    prompt: `Event to watch for:\n${condition}\n\nPosts:\n${list}`,
  });
  const m = /\{[\s\S]*\}/.exec(reply.text);
  if (!m) throw new Error('match check: no JSON');
  const j = JSON.parse(m[0]) as Partial<MatchVerdict>;
  return {
    match: j.match === true,
    stance: j.stance ?? 'unrelated',
    summary: String(j.summary ?? ''),
    reason: String(j.reason ?? ''),
    quotes: Array.isArray(j.quotes) ? j.quotes.map(String) : [],
  };
}

const postUrl = (p: { uri: string; handle: string }) => {
  const m = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/(.+)$/.exec(p.uri);
  return m
    ? `https://bsky.app/profile/${p.handle || m[1]}/post/${m[2]}`
    : p.uri;
};

export class WatchEngine {
  private readonly log = new Logger('WatchEngine');
  private watches = new Map<string, LiveWatch>();
  private queue: JetPost[] = [];
  private timer?: NodeJS.Timeout;
  private flushing = false;
  private checking = new Set<string>();

  constructor(private readonly embedder: Embedder = defaultEmbedder()) {}

  /** All DIDs followed by active watches, for the Jetstream subscription. Also refreshes state. */
  async dids(): Promise<string[]> {
    await this.reload();
    const all = new Set<string>();
    for (const w of this.watches.values())
      for (const d of w.handles.keys()) all.add(d);
    return [...all];
  }

  start() {
    this.timer = setInterval(() => void this.flush(), WATCH_CONFIG.batchMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  push(p: JetPost) {
    this.queue.push(p);
  }

  /** Load active watches; keep the in-memory clusters of watches already loaded. */
  async reload() {
    const rows = (
      await pool.query<{
        id: string;
        name: string;
        condition: string;
        discord_webhook: string | null;
        project_webhook: string | null;
      }>(
        `SELECT w.id, w.name, w.condition, w.discord_webhook,
                p.discord_webhook_url AS project_webhook
         FROM watch w LEFT JOIN project p ON p.id = w.project_id
         WHERE w.status = 'active'`,
      )
    ).rows;
    const next = new Map<string, LiveWatch>();
    for (const r of rows) {
      const rules = await loadRules(r.id);
      const acc = await pool.query<{ did: string; handle: string }>(
        `SELECT did, handle FROM watch_account WHERE watch_id = $1`,
        [r.id],
      );
      const prev = this.watches.get(r.id);
      const state = prev?.state ?? new WatchClusters(rules);
      if (prev) Object.assign(state.rules, rules);
      else state.clusters = await this.restore(r.id, rules.windowMinutes);
      next.set(r.id, {
        id: r.id,
        name: r.name,
        condition: r.condition,
        webhook: webhookFor(r.discord_webhook ?? r.project_webhook),
        handles: new Map(acc.rows.map((a) => [a.did, a.handle])),
        state,
      });
    }
    this.watches = next;
  }

  /** Clusters still inside the window survive a restart. */
  private async restore(
    watchId: string,
    windowMinutes: number,
  ): Promise<WCluster[]> {
    const cs = await pool.query<{
      id: string;
      centroid: string;
      first_at: Date;
      last_at: Date;
      checked_size: number | null;
      alerted_at: Date | null;
    }>(
      `SELECT id, centroid::text, first_at, last_at, checked_size, alerted_at FROM watch_cluster
       WHERE watch_id = $1 AND last_at >= now() - make_interval(mins => $2)`,
      [watchId, windowMinutes],
    );
    if (!cs.rows.length) return [];
    const ps = await pool.query<{
      id: string;
      cluster_id: string;
      did: string;
      handle: string | null;
      uri: string;
      text: string;
      created_at: Date;
      score: number | null;
      copy_of: string | null;
      embedding: string;
    }>(
      `SELECT id, cluster_id, did, handle, uri, text, created_at, score, copy_of, embedding::text
       FROM watch_post WHERE cluster_id = ANY($1::uuid[]) AND embedding IS NOT NULL`,
      [cs.rows.map((c) => c.id)],
    );
    return cs.rows.map((c) => ({
      id: c.id,
      centroid: vec(c.centroid),
      firstAt: c.first_at,
      lastAt: c.last_at,
      checkedSize: c.checked_size,
      alerted: !!c.alerted_at,
      posts: ps.rows
        .filter((p) => p.cluster_id === c.id)
        .map((p) => ({
          id: p.id,
          did: p.did,
          handle: p.handle ?? '',
          uri: p.uri,
          text: p.text,
          at: p.created_at,
          vec: vec(p.embedding),
          score: p.score ?? 0,
          copyOf: p.copy_of,
        })),
    }));
  }

  /** Micro-batch: embed every queued post in one call, then run steps 1-4 per watch. */
  async flush() {
    if (this.flushing || !this.queue.length) return;
    this.flushing = true;
    const batch = this.queue.splice(0);
    try {
      const vecs = (await this.embedder.embed(batch.map((p) => p.text))).map(
        normalize,
      );
      batch.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      for (const [i, p] of batch.entries())
        for (const w of this.watches.values()) {
          const handle = w.handles.get(p.did);
          if (handle === undefined) continue;
          const r = w.state.add({
            did: p.did,
            handle,
            uri: p.uri,
            text: p.text,
            at: p.createdAt,
            vec: vecs[i],
          });
          if (r.kind !== 'added') continue;
          await this.persist(w.id, r.post, r.cluster, r.created);
          if (r.accounts >= w.state.rules.minAccounts)
            void this.check(w, r.cluster);
        }
    } catch (e) {
      this.log.warn(
        `flush failed (${batch.length} posts dropped): ${(e as Error).message}`,
      );
    } finally {
      this.flushing = false;
    }
  }

  private async persist(
    watchId: string,
    p: WPost,
    c: WCluster,
    created: boolean,
  ) {
    if (created)
      await pool.query(
        `INSERT INTO watch_cluster (id, watch_id, centroid, size, first_at, last_at)
         VALUES ($1, $2, $3::vector, 1, $4, $4)`,
        [c.id, watchId, toSql(c.centroid), p.at],
      );
    else
      await pool.query(
        `UPDATE watch_cluster SET centroid = $2::vector, size = $3, last_at = $4 WHERE id = $1`,
        [c.id, toSql(c.centroid), c.posts.length, c.lastAt],
      );
    await pool.query(
      `INSERT INTO watch_post (id, watch_id, did, handle, uri, text, created_at, score, cluster_id, copy_of, embedding)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::vector)
       ON CONFLICT (watch_id, uri) DO NOTHING`,
      [
        p.id,
        watchId,
        p.did,
        p.handle,
        p.uri,
        p.text,
        p.at,
        p.score,
        c.id,
        p.copyOf,
        toSql(p.vec),
      ],
    );
  }

  /** Steps 5-6. Re-checked only when the cluster grew since the last check; alerts once. */
  private async check(w: LiveWatch, c: WCluster) {
    if (c.alerted || this.checking.has(c.id)) return;
    if (c.checkedSize !== null && c.posts.length <= c.checkedSize) return;
    this.checking.add(c.id);
    const size = c.posts.length;
    try {
      const v = await matchCheck(w.condition, c.posts);
      c.checkedSize = size;
      await pool.query(
        `UPDATE watch_cluster SET checked_size = $2 WHERE id = $1`,
        [c.id, size],
      );
      if (!v.match || v.stance !== 'confirms') {
        this.log.log(
          `watch ${w.name}: cluster ${c.id} not confirmed (${v.stance}): ${v.reason}`,
        );
        return;
      }
      await this.alert(w, c, v);
    } catch (e) {
      this.log.warn(
        `match check failed for cluster ${c.id}: ${(e as Error).message}`,
      );
    } finally {
      this.checking.delete(c.id);
    }
  }

  private async alert(w: LiveWatch, c: WCluster, v: MatchVerdict) {
    const evidence = c.posts
      .filter((p) => !p.copyOf)
      .concat(c.posts.filter((p) => p.copyOf))
      .slice(0, WATCH_CONFIG.llmMaxPosts)
      .map((p) => ({ handle: p.handle, uri: p.uri, text: p.text }));
    const saved = await pool.query<{ id: string }>(
      `INSERT INTO watch_alert (watch_id, cluster_id, level, summary, evidence, llm_reason)
       VALUES ($1, $2, 'early', $3, $4::jsonb, $5)
       ON CONFLICT (cluster_id) DO NOTHING RETURNING id`,
      [w.id, c.id, v.summary || w.name, JSON.stringify(evidence), v.reason],
    );
    c.alerted = true;
    await pool.query(
      `UPDATE watch_cluster SET alerted_at = now() WHERE id = $1`,
      [c.id],
    );
    if (!saved.rows.length) return; // already alerted (another process)
    const accounts = new Set(c.posts.map((p) => p.did)).size;
    this.log.log(`ALERT ${w.name}: ${v.summary} (${accounts} accounts)`);
    if (!w.webhook) return;
    const r = await sendDiscord(w.webhook, {
      embeds: [
        {
          title: `Early signal: ${w.name}`.slice(0, 256),
          description: v.summary.slice(0, 2000),
          color: 0xf5a623,
          fields: [
            {
              name: `${accounts} independent accounts on Bluesky`,
              value: evidence
                .slice(0, 5)
                .map(
                  (p) =>
                    `[@${p.handle}](${postUrl(p)}): ${p.text.replace(/\s+/g, ' ').slice(0, 140)}`,
                )
                .join('\n')
                .slice(0, 1024),
            },
          ],
          timestamp: new Date().toISOString(),
          footer: {
            text: 'Early lane: social posts, not yet confirmed by news',
          },
        },
      ],
    });
    if (!r.ok) this.log.warn(`discord delivery failed: ${r.error ?? r.status}`);
  }
}

export { postUrl };
