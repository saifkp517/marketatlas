import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { pool } from '../db/client';
import { defaultEmbedder } from '../pipeline/stories/embedder';
import { normalize, toSql } from '../pipeline/stories/vectors';
import {
  authorPosts,
  BskyProfile,
  getProfile,
  getProfiles,
  isEnglish,
  searchActors,
} from './bsky';
import { deriveThreshold, WatchClusters, WCluster } from './cluster';
import { WATCH_CONFIG } from './config';
import { loadRules, postUrl, WatchEngine } from './engine';
import { JetstreamListener } from './jetstream';

export interface AccountSpec {
  /** Handle or DID. */
  handle: string;
  reason?: string;
}

export interface WatchSpec {
  organizationId: string;
  projectId?: string | null;
  name: string;
  condition: string;
  keywords?: string[];
  examples?: string[];
  negatives?: string[];
  minAccounts?: number;
  windowMinutes?: number;
  discordWebhook?: string | null;
  createdBy?: string | null;
  accounts: AccountSpec[];
}

export type WatchPatch = Partial<
  Omit<WatchSpec, 'organizationId' | 'createdBy'>
> & {
  status?: 'active' | 'paused';
};

export interface AccountResult {
  did: string;
  handle: string;
  displayName: string | null;
  description: string | null;
  followers: number;
  posts: number;
  createdAt: string | null;
}

/**
 * Watches API (called by the setup agent's MCP tools) plus the live lane: when
 * BLUESKY_ENABLED=1 it runs the Jetstream listener feeding the watch engine.
 */
@Injectable()
export class WatchService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(WatchService.name);
  private readonly embedder = defaultEmbedder();
  readonly engine = new WatchEngine(this.embedder);
  listener?: JetstreamListener;

  get enabled() {
    return process.env.BLUESKY_ENABLED === '1';
  }

  async onModuleInit() {
    if (!this.enabled) return;
    this.engine.start();
    this.listener = new JetstreamListener(
      () => this.engine.dids(),
      (p) => this.engine.push(p),
    );
    await this.listener.start();
    this.log.log('Bluesky watch lane started');
  }

  onModuleDestroy() {
    this.listener?.stop();
    this.engine.stop();
  }

  /** Real accounts only: search, then full profiles for followers / posts / age. */
  async searchAccounts(query: string, limit = 10): Promise<AccountResult[]> {
    const found = await searchActors(query, limit);
    if (!found.length) return [];
    const full = await getProfiles(found.map((a) => a.did));
    return full
      .filter((p) => p.handle !== 'handle.invalid' && (p.postsCount ?? 0) > 0)
      .map(toAccount);
  }

  async createWatch(
    spec: WatchSpec,
  ): Promise<{ id: string; threshold: number; accounts: number }> {
    if (!spec.name?.trim() || !spec.condition?.trim())
      throw new BadRequestException('name and condition are required');
    const accounts = await this.resolveAccounts(spec.accounts);
    const examples = clean(spec.examples);
    const negatives = clean(spec.negatives);
    const [ex, neg] = await this.embedSets(examples, negatives);
    const threshold = deriveThreshold(ex, neg);
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO watch (organization_id, project_id, name, condition, keywords, examples, negatives,
                            min_accounts, window_minutes, threshold, discord_webhook, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [
          spec.organizationId,
          spec.projectId ?? null,
          spec.name.trim(),
          spec.condition.trim(),
          clean(spec.keywords),
          examples,
          negatives,
          spec.minAccounts ?? 3,
          spec.windowMinutes ?? 60,
          threshold,
          spec.discordWebhook ?? null,
          spec.createdBy ?? null,
        ],
      );
      const id = rows[0].id;
      await insertExamples(c, id, examples, ex, negatives, neg);
      await insertAccounts(c, id, accounts);
      await c.query('COMMIT');
      return { id, threshold, accounts: accounts.length };
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }

  async updateWatch(id: string, patch: WatchPatch) {
    const cur = await this.getWatch(id);
    const accounts = patch.accounts
      ? await this.resolveAccounts(patch.accounts)
      : null;
    const examples = patch.examples ? clean(patch.examples) : cur.examples;
    const negatives = patch.negatives ? clean(patch.negatives) : cur.negatives;
    const reembed = !!(patch.examples || patch.negatives);
    const [ex, neg] = reembed
      ? await this.embedSets(examples, negatives)
      : [[], []];
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `UPDATE watch SET project_id = $2, name = $3, condition = $4, keywords = $5, examples = $6,
           negatives = $7, min_accounts = $8, window_minutes = $9, discord_webhook = $10, status = $11,
           threshold = $12
         WHERE id = $1`,
        [
          id,
          patch.projectId !== undefined ? patch.projectId : cur.project_id,
          patch.name ?? cur.name,
          patch.condition ?? cur.condition,
          patch.keywords ? clean(patch.keywords) : cur.keywords,
          examples,
          negatives,
          patch.minAccounts ?? cur.min_accounts,
          patch.windowMinutes ?? cur.window_minutes,
          patch.discordWebhook !== undefined
            ? patch.discordWebhook
            : cur.discord_webhook,
          patch.status ?? cur.status,
          reembed ? deriveThreshold(ex, neg) : cur.threshold,
        ],
      );
      if (reembed) {
        await c.query(`DELETE FROM watch_example WHERE watch_id = $1`, [id]);
        await insertExamples(c, id, examples, ex, negatives, neg);
      }
      if (accounts) {
        await c.query(`DELETE FROM watch_account WHERE watch_id = $1`, [id]);
        await insertAccounts(c, id, accounts);
      }
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
    return this.getWatch(id);
  }

  pauseWatch(id: string) {
    return this.updateWatch(id, { status: 'paused' });
  }

  async deleteWatch(id: string) {
    await pool.query(`DELETE FROM watch WHERE id = $1`, [id]);
  }

  async listWatches(orgId: string) {
    const { rows } = await pool.query<Record<string, unknown>>(
      `SELECT w.*, (SELECT count(*)::int FROM watch_account a WHERE a.watch_id = w.id) AS account_count,
              (SELECT max(created_at) FROM watch_alert al WHERE al.watch_id = w.id) AS last_alert_at
       FROM watch w WHERE w.organization_id = $1 ORDER BY w.created_at DESC`,
      [orgId],
    );
    return rows;
  }

  async getAlerts(watchId: string, limit = 20) {
    const { rows } = await pool.query<{
      id: string;
      watch_id: string;
      cluster_id: string;
      level: 'early';
      summary: string;
      evidence: { handle: string; uri: string; text: string }[];
      llm_reason: string | null;
      created_at: Date;
    }>(
      `SELECT * FROM watch_alert WHERE watch_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [watchId, limit],
    );
    return rows;
  }

  /**
   * Dry run of steps 1-4 on the accounts' recent posts (getAuthorFeed): which clusters would
   * have formed and which would have passed the independence gate. No LLM, no alert, no writes.
   */
  async previewWatch(spec: WatchSpec, hours = 24) {
    const accounts = await this.resolveAccounts(spec.accounts);
    const examples = clean(spec.examples);
    const negatives = clean(spec.negatives);
    const [ex, neg] = await this.embedSets(examples, negatives);
    const rules = {
      keywords: clean(spec.keywords),
      threshold: deriveThreshold(ex, neg),
      minAccounts: spec.minAccounts ?? 3,
      windowMinutes: spec.windowMinutes ?? 60,
      examples: ex,
      negatives: neg,
    };
    const since = new Date(Date.now() - hours * 3_600_000);
    const posts = (
      await Promise.all(
        accounts.map((a) =>
          authorPosts(
            a.did,
            since,
            WATCH_CONFIG.previewMaxPostsPerAccount,
          ).catch(() => []),
        ),
      )
    )
      .flat()
      .filter((p) => p.text && isEnglish(p.langs))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const vecs = (await this.embedder.embed(posts.map((p) => p.text))).map(
      normalize,
    );
    const state = new WatchClusters(rules);
    const peak = new Map<string, number>();
    const all = new Map<string, WCluster>();
    let passed = 0;
    let repeats = 0;
    for (const [i, p] of posts.entries()) {
      const r = state.add({
        did: p.did,
        handle: p.handle,
        uri: p.uri,
        text: p.text,
        at: p.createdAt,
        vec: vecs[i],
      });
      if (r.kind === 'dropped') {
        if (r.reason === 'repeat') repeats++;
        continue;
      }
      passed++;
      peak.set(r.cluster.id, Math.max(peak.get(r.cluster.id) ?? 0, r.accounts));
      // Every cluster for the report, including ones already out of the window.
      all.set(r.cluster.id, r.cluster);
    }
    const clusters = [...all.values()]
      .map((c) => ({
        posts: c.posts.length,
        independentAccounts: peak.get(c.id) ?? 0,
        wouldCheck: (peak.get(c.id) ?? 0) >= rules.minAccounts,
        firstAt: c.firstAt,
        lastAt: c.lastAt,
        sample: c.posts.slice(0, 5).map((p) => ({
          handle: p.handle,
          url: postUrl(p),
          text: p.text.slice(0, 280),
          score: Number(p.score.toFixed(3)),
          copy: !!p.copyOf,
        })),
      }))
      .sort(
        (a, b) =>
          b.independentAccounts - a.independentAccounts || b.posts - a.posts,
      );
    return {
      hours,
      threshold: rules.threshold,
      accounts: accounts.length,
      postsFetched: posts.length,
      postsPassedPrefilter: passed,
      sameAccountRepeats: repeats,
      clusters,
    };
  }

  /** Rules as the live engine sees them; handy for debugging a watch. */
  rules(watchId: string) {
    return loadRules(watchId);
  }

  private async getWatch(id: string) {
    const { rows } = await pool.query<{
      id: string;
      project_id: string | null;
      name: string;
      condition: string;
      keywords: string[];
      examples: string[];
      negatives: string[];
      min_accounts: number;
      window_minutes: number;
      threshold: number;
      discord_webhook: string | null;
      status: 'active' | 'paused';
    }>(`SELECT * FROM watch WHERE id = $1`, [id]);
    if (!rows[0]) throw new NotFoundException('watch not found');
    return rows[0];
  }

  /** 1-200 accounts; handles/DIDs resolved to real profiles via getProfile. */
  private async resolveAccounts(specs: AccountSpec[]) {
    const n = specs?.length ?? 0;
    if (n < WATCH_CONFIG.minAccounts || n > WATCH_CONFIG.maxAccounts)
      throw new BadRequestException(
        `a watch needs ${WATCH_CONFIG.minAccounts}-${WATCH_CONFIG.maxAccounts} accounts (got ${n})`,
      );
    const out: {
      did: string;
      handle: string;
      reason: string | null;
      followers: number;
    }[] = [];
    const missing: string[] = [];
    for (const s of specs) {
      const actor = s.handle.trim().replace(/^@/, '');
      try {
        const p = await getProfile(actor);
        if (!out.some((o) => o.did === p.did))
          out.push({
            did: p.did,
            handle: p.handle,
            reason: s.reason ?? null,
            followers: p.followersCount ?? 0,
          });
      } catch {
        missing.push(actor);
      }
    }
    if (missing.length)
      throw new BadRequestException(
        `unknown Bluesky accounts: ${missing.join(', ')}`,
      );
    return out;
  }

  /** One embedding call for examples + negatives together. */
  private async embedSets(
    examples: string[],
    negatives: string[],
  ): Promise<[number[][], number[][]]> {
    const all = [...examples, ...negatives];
    const v = all.length ? (await this.embedder.embed(all)).map(normalize) : [];
    return [v.slice(0, examples.length), v.slice(examples.length)];
  }
}

const clean = (xs?: string[]) =>
  (xs ?? []).map((x) => x.trim()).filter(Boolean);

const toAccount = (p: BskyProfile): AccountResult => ({
  did: p.did,
  handle: p.handle,
  displayName: p.displayName ?? null,
  description: p.description ?? null,
  followers: p.followersCount ?? 0,
  posts: p.postsCount ?? 0,
  createdAt: p.createdAt ?? null,
});

type Q = { query: (sql: string, params: unknown[]) => Promise<unknown> };

async function insertExamples(
  c: Q,
  watchId: string,
  examples: string[],
  ex: number[][],
  negatives: string[],
  neg: number[][],
) {
  const rows = [
    ...examples.map((t, i) => ['example', t, ex[i]] as const),
    ...negatives.map((t, i) => ['negative', t, neg[i]] as const),
  ];
  for (const [kind, text, v] of rows)
    await c.query(
      `INSERT INTO watch_example (watch_id, kind, text, embedding) VALUES ($1, $2, $3, $4::vector)`,
      [watchId, kind, text, toSql(v)],
    );
}

async function insertAccounts(
  c: Q,
  watchId: string,
  accounts: {
    did: string;
    handle: string;
    reason: string | null;
    followers: number;
  }[],
) {
  for (const a of accounts)
    await c.query(
      `INSERT INTO watch_account (watch_id, did, handle, reason, followers) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (watch_id, did) DO NOTHING`,
      [watchId, a.did, a.handle, a.reason, a.followers],
    );
}
