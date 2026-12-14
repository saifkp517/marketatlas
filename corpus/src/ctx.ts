import type { Log } from './log.ts';
import type { MemoryGuard, Sizing } from './memory.ts';

/** What one corpus run shares: the window, the live batch sizes, the memory guard and the log. */
export interface RunCtx {
  /** corpus size in days (CORPUS_DAYS): ingest window, expiry cutoff and embed window */
  days: number;
  sizing: Sizing;
  guard: MemoryGuard;
  log: Log;
}
