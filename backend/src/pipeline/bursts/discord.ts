/** Discord webhook delivery: plain fetch, 429 retry_after honoured, never throws. */

export interface DiscordEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}
export interface DiscordEmbed {
  title: string;
  url?: string;
  description?: string;
  color?: number;
  fields?: DiscordEmbedField[];
  timestamp?: string;
  footer?: { text: string };
}
export interface DiscordMessage {
  content?: string;
  embeds?: DiscordEmbed[];
}

export interface SendResult {
  ok: boolean;
  status?: number;
  attempts: number;
  error?: string;
}

export interface SendDeps {
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  /** Longest wait we accept for one retry_after. */
  maxWaitMs?: number;
}

const HOSTS = /^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/;

/** Only Discord's own webhook URLs: https://discord.com/api/webhooks/<id>/<token>. */
export function isDiscordWebhook(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      HOSTS.test(u.hostname) &&
      /^\/api(?:\/v\d+)?\/webhooks\/\d+\/[\w-]+\/?$/.test(u.pathname)
    );
  } catch {
    return false;
  }
}

/** A project's own webhook, else the DISCORD_WEBHOOK_URL env fallback, else null. */
export function webhookFor(
  projectUrl: string | null | undefined,
): string | null {
  if (isDiscordWebhook(projectUrl)) return projectUrl as string;
  const env = process.env.DISCORD_WEBHOOK_URL;
  return isDiscordWebhook(env) ? (env as string) : null;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function sendDiscord(
  url: string,
  msg: DiscordMessage,
  deps: SendDeps = {},
): Promise<SendResult> {
  const doFetch = deps.fetchFn ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  const max = deps.maxAttempts ?? 3;
  const cap = deps.maxWaitMs ?? 30_000;
  let attempts = 0;
  let last: SendResult = { ok: false, attempts: 0, error: 'not sent' };
  while (attempts < max) {
    attempts++;
    try {
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...msg, allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return { ok: true, status: res.status, attempts };
      if (res.status === 429) {
        let waitMs = 1000;
        try {
          const body = (await res.json()) as { retry_after?: number };
          if (typeof body.retry_after === 'number')
            waitMs = body.retry_after * 1000;
        } catch {
          const h = Number(res.headers.get('retry-after'));
          if (h > 0) waitMs = h * 1000;
        }
        last = { ok: false, status: 429, attempts, error: 'rate limited' };
        if (attempts < max) await sleep(Math.min(Math.ceil(waitMs), cap));
        continue;
      }
      // Other HTTP errors: a bad webhook will not get better by retrying.
      return {
        ok: false,
        status: res.status,
        attempts,
        error: `HTTP ${res.status}`,
      };
    } catch (e) {
      last = { ok: false, attempts, error: (e as Error).message };
      if (attempts < max) await sleep(1000);
    }
  }
  return last;
}
