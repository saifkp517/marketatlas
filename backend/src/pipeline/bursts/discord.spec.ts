import { isDiscordWebhook, sendDiscord, webhookFor } from './discord';

const URL_OK = 'https://discord.com/api/webhooks/123456789/abc-DEF_ghi';
const msg = { content: 'hi' };
const resp = (
  status: number,
  body?: unknown,
  headers: Record<string, string> = {},
) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers,
  });

describe('sendDiscord', () => {
  it('posts the embed json and succeeds on 204', async () => {
    const f = jest.fn().mockResolvedValue(resp(204));
    const r = await sendDiscord(URL_OK, msg, {
      fetchFn: f,
      sleep: async () => {},
    });
    expect(r).toEqual({ ok: true, status: 204, attempts: 1 });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(URL_OK);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toMatchObject({
      content: 'hi',
      allowed_mentions: { parse: [] },
    });
  });

  it('waits retry_after on 429, then succeeds', async () => {
    const f = jest
      .fn()
      .mockResolvedValueOnce(resp(429, { retry_after: 1.5 }))
      .mockResolvedValueOnce(resp(204));
    const sleep = jest.fn().mockResolvedValue(undefined);
    const r = await sendDiscord(URL_OK, msg, { fetchFn: f, sleep });
    expect(r.ok).toBe(true);
    expect(r.attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(1500);
  });

  it('falls back to the Retry-After header when the 429 body is not json', async () => {
    const f = jest
      .fn()
      .mockResolvedValueOnce(
        new Response('slow down', {
          status: 429,
          headers: { 'retry-after': '2' },
        }),
      )
      .mockResolvedValueOnce(resp(204));
    const sleep = jest.fn().mockResolvedValue(undefined);
    expect((await sendDiscord(URL_OK, msg, { fetchFn: f, sleep })).ok).toBe(
      true,
    );
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it('gives up after maxAttempts of 429 without throwing', async () => {
    const f = jest
      .fn()
      .mockImplementation(async () => resp(429, { retry_after: 0.1 }));
    const sleep = jest.fn().mockResolvedValue(undefined);
    const r = await sendDiscord(URL_OK, msg, {
      fetchFn: f,
      sleep,
      maxAttempts: 3,
    });
    expect(r).toMatchObject({ ok: false, status: 429, attempts: 3 });
    expect(f).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('caps a huge retry_after', async () => {
    const f = jest
      .fn()
      .mockResolvedValueOnce(resp(429, { retry_after: 9999 }))
      .mockResolvedValueOnce(resp(204));
    const sleep = jest.fn().mockResolvedValue(undefined);
    await sendDiscord(URL_OK, msg, { fetchFn: f, sleep, maxWaitMs: 5000 });
    expect(sleep).toHaveBeenCalledWith(5000);
  });

  it('does not retry a 404 and does not throw', async () => {
    const f = jest
      .fn()
      .mockResolvedValue(resp(404, { message: 'Unknown Webhook' }));
    const r = await sendDiscord(URL_OK, msg, {
      fetchFn: f,
      sleep: async () => {},
    });
    expect(r).toMatchObject({ ok: false, status: 404, attempts: 1 });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('survives network errors (retries, then reports failure)', async () => {
    const f = jest.fn().mockRejectedValue(new Error('ECONNRESET'));
    const sleep = jest.fn().mockResolvedValue(undefined);
    const r = await sendDiscord(URL_OK, msg, {
      fetchFn: f,
      sleep,
      maxAttempts: 2,
    });
    expect(r).toMatchObject({ ok: false, attempts: 2, error: 'ECONNRESET' });
  });
});

describe('webhook urls', () => {
  const saved = process.env.DISCORD_WEBHOOK_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.DISCORD_WEBHOOK_URL;
    else process.env.DISCORD_WEBHOOK_URL = saved;
  });
  it('accepts only Discord webhook urls', () => {
    expect(isDiscordWebhook(URL_OK)).toBe(true);
    expect(isDiscordWebhook('http://discord.com/api/webhooks/1/x')).toBe(false);
    expect(isDiscordWebhook('https://evil.example/api/webhooks/1/x')).toBe(
      false,
    );
    expect(
      isDiscordWebhook('https://discord.com.evil.example/api/webhooks/1/x'),
    ).toBe(false);
    expect(isDiscordWebhook('https://discord.com/api/other')).toBe(false);
    expect(isDiscordWebhook(null)).toBe(false);
  });
  it('project url wins, env is the fallback', () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/9/env';
    expect(webhookFor(URL_OK)).toBe(URL_OK);
    expect(webhookFor(null)).toBe('https://discord.com/api/webhooks/9/env');
    delete process.env.DISCORD_WEBHOOK_URL;
    expect(webhookFor(null)).toBeNull();
  });
});
