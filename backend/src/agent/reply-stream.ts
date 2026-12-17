import type { Response } from 'express';
import type { SearchEvent } from '../llm/claude-agent';
import type { TurnSummary } from './agent-chat.service';
import type { HeadlineTable } from './capabilities';

export interface TurnEvents {
  signal?: AbortSignal;
  onText?: (delta: string | null) => void;
  onSearch?: (e: SearchEvent) => void;
  onChart?: (c: HeadlineTable) => void;
}

/**
 * One turn as JSON, or with ?stream=1 as NDJSON lines: {"type":"text","delta"} while the reply
 * is written, {"type":"search","query"} during a search, {"type":"chart","chart"} with its result table ({"type":"reset"} when the model starts a new message), then {"type":"done","turn"}
 * or {"type":"error","message"}. Errors before the first line are plain HTTP errors.
 */
export async function sendTurn(
  res: Response,
  stream: string | undefined,
  run: (events: TurnEvents) => Promise<TurnSummary>,
) {
  if (stream !== '1') return res.json(await run({}));
  const abort = new AbortController();
  res.on('close', () => !res.writableEnded && abort.abort());
  const line = (o: object) => {
    if (!res.headersSent) {
      res.status(200).set({
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-cache',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
    }
    res.write(JSON.stringify(o) + '\n');
  };
  try {
    const turn = await run({
      signal: abort.signal,
      onText: (delta) =>
        line(delta === null ? { type: 'reset' } : { type: 'text', delta }),
      onSearch: (e) => line({ type: 'search', ...e }),
      onChart: (chart) => line({ type: 'chart', chart }),
    });
    line({ type: 'done', turn });
  } catch (e) {
    if (!res.headersSent) throw e;
    line({
      type: 'error',
      message:
        (e as { response?: { message?: string } }).response?.message ??
        (e as Error).message,
    });
  }
  res.end();
}
