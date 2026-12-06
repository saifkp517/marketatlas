/**
 * Bluesky Jetstream listener: one WebSocket for the DIDs of all active watches.
 * Uses Node's built-in WebSocket (Node >= 22). Reconnects with backoff and resumes from the
 * last time_us (in memory, plus the watch_cursor row so restarts resume too).
 */
import { Logger } from '@nestjs/common';
import { pool } from '../db/client';
import { isEnglish } from './bsky';
import { WATCH_CONFIG } from './config';

export interface JetPost {
  did: string;
  uri: string;
  text: string;
  createdAt: Date;
  timeUs: number;
}

interface JetEvent {
  did: string;
  time_us: number;
  kind: string;
  commit?: {
    operation: string;
    collection: string;
    rkey: string;
    record?: { text?: string; createdAt?: string; langs?: string[] };
  };
}

const CURSOR_ID = 'jetstream';

export class JetstreamListener {
  private readonly log = new Logger('Jetstream');
  private ws?: WebSocket;
  private dids: string[] = [];
  private cursor: number | null = null;
  private savedAt = 0;
  private backoff: number = WATCH_CONFIG.reconnectMinMs;
  private reloadTimer?: NodeJS.Timeout;
  private retryTimer?: NodeJS.Timeout;
  private stopped = false;
  /** Posts received since start, for logging and the verify script. */
  received = 0;

  constructor(
    private readonly loadDids: () => Promise<string[]>,
    private readonly onPost: (p: JetPost) => void,
  ) {}

  async start() {
    this.stopped = false;
    const r = await pool.query<{ time_us: string }>(
      `SELECT time_us FROM watch_cursor WHERE id = $1`,
      [CURSOR_ID],
    );
    if (r.rows[0]) this.cursor = Number(r.rows[0].time_us);
    await this.reload(true);
    this.reloadTimer = setInterval(
      () => void this.reload(false),
      WATCH_CONFIG.didReloadMs,
    );
  }

  stop() {
    this.stopped = true;
    clearInterval(this.reloadTimer);
    clearTimeout(this.retryTimer);
    this.ws?.close();
    void this.saveCursor(true);
  }

  /** Reconnect only when the DID set changed. */
  private async reload(force: boolean) {
    try {
      const next = [...new Set(await this.loadDids())]
        .sort()
        .slice(0, WATCH_CONFIG.maxDids);
      const same =
        next.length === this.dids.length &&
        next.every((d, i) => d === this.dids[i]);
      if (same && !force) return;
      this.dids = next;
      this.log.log(`following ${next.length} DIDs`);
      this.connect();
    } catch (e) {
      this.log.warn(`DID reload failed: ${(e as Error).message}`);
    }
  }

  private connect() {
    if (this.ws) {
      const old = this.ws;
      this.ws = undefined;
      old.close();
    }
    clearTimeout(this.retryTimer);
    if (this.stopped || !this.dids.length) return;
    const q = new URLSearchParams({ wantedCollections: 'app.bsky.feed.post' });
    for (const d of this.dids) q.append('wantedDids', d);
    if (this.cursor)
      q.set('cursor', String(this.cursor - WATCH_CONFIG.cursorRewindUs));
    const ws = new WebSocket(`${WATCH_CONFIG.jetstreamUrl}?${q}`);
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = WATCH_CONFIG.reconnectMinMs;
    };
    ws.onmessage = (m: MessageEvent) => this.handle(String(m.data));
    ws.onerror = () => undefined; // onclose follows
    ws.onclose = () => {
      if (this.ws !== ws || this.stopped) return; // replaced on purpose
      this.ws = undefined;
      this.log.warn(`closed, retry in ${this.backoff}ms`);
      this.retryTimer = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, WATCH_CONFIG.reconnectMaxMs);
    };
  }

  private handle(raw: string) {
    let e: JetEvent;
    try {
      e = JSON.parse(raw) as JetEvent;
    } catch {
      return;
    }
    this.cursor = e.time_us;
    void this.saveCursor(false);
    const c = e.commit;
    if (e.kind !== 'commit' || !c || c.operation !== 'create') return;
    if (c.collection !== 'app.bsky.feed.post' || !c.record?.text) return;
    if (!isEnglish(c.record.langs)) return;
    this.received++;
    // Clients can backdate createdAt; trust it only near the relay's own time.
    const seen = e.time_us / 1000;
    const claimed = Date.parse(c.record.createdAt ?? '');
    const at = Math.abs(claimed - seen) <= 600_000 ? claimed : seen;
    this.onPost({
      did: e.did,
      uri: `at://${e.did}/${c.collection}/${c.rkey}`,
      text: c.record.text,
      createdAt: new Date(at),
      timeUs: e.time_us,
    });
  }

  private async saveCursor(force: boolean) {
    const now = Date.now();
    if (
      !this.cursor ||
      (!force && now - this.savedAt < WATCH_CONFIG.cursorSaveMs)
    )
      return;
    this.savedAt = now;
    try {
      await pool.query(
        `INSERT INTO watch_cursor (id, time_us, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (id) DO UPDATE SET time_us = EXCLUDED.time_us, updated_at = now()`,
        [CURSOR_ID, this.cursor],
      );
    } catch (e) {
      this.log.warn(`cursor save failed: ${(e as Error).message}`);
    }
  }
}
