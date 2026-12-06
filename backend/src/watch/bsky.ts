/** Public Bluesky AppView calls (no auth). Only what the watch lane needs. */
import { WATCH_CONFIG } from './config';

const API = 'https://public.api.bsky.app/xrpc';

export interface BskyProfile {
  did: string;
  handle: string;
  displayName?: string;
  description?: string;
  followersCount?: number;
  postsCount?: number;
  createdAt?: string;
}

export interface BskyPost {
  did: string;
  handle: string;
  uri: string;
  text: string;
  createdAt: Date;
  langs?: string[];
}

async function get<T>(
  method: string,
  params: Record<string, string | string[]>,
): Promise<T> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    for (const x of Array.isArray(v) ? v : [v]) q.append(k, x);
  const res = await fetch(`${API}/${method}?${q}`, {
    signal: AbortSignal.timeout(WATCH_CONFIG.bskyTimeoutMs),
  });
  if (!res.ok) throw new Error(`bsky ${method}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function searchActors(
  q: string,
  limit: number,
): Promise<BskyProfile[]> {
  const r = await get<{ actors: BskyProfile[] }>(
    'app.bsky.actor.searchActors',
    {
      q,
      limit: String(Math.min(limit, 100)),
    },
  );
  return r.actors;
}

/** Full profiles (followers, posts, createdAt); 25 actors per call is the API cap. */
export async function getProfiles(actors: string[]): Promise<BskyProfile[]> {
  const out: BskyProfile[] = [];
  for (let i = 0; i < actors.length; i += 25) {
    const r = await get<{ profiles: BskyProfile[] }>(
      'app.bsky.actor.getProfiles',
      {
        actors: actors.slice(i, i + 25),
      },
    );
    out.push(...r.profiles);
  }
  return out;
}

export function getProfile(actor: string): Promise<BskyProfile> {
  return get<BskyProfile>('app.bsky.actor.getProfile', { actor });
}

interface FeedItem {
  post: {
    uri: string;
    author: { did: string; handle: string };
    record: { text?: string; createdAt?: string; langs?: string[] };
  };
  reason?: unknown;
}

/** Own posts (and replies) since `since`, reposts skipped. Pages until older or `max`. */
export async function authorPosts(
  actor: string,
  since: Date,
  max: number,
): Promise<BskyPost[]> {
  const out: BskyPost[] = [];
  let cursor: string | undefined;
  while (out.length < max) {
    const r = await get<{ feed: FeedItem[]; cursor?: string }>(
      'app.bsky.feed.getAuthorFeed',
      {
        actor,
        limit: '100',
        filter: 'posts_with_replies',
        ...(cursor ? { cursor } : {}),
      },
    );
    let older = false;
    for (const it of r.feed) {
      if (it.reason) continue; // repost or pin
      const at = new Date(it.post.record.createdAt ?? 0);
      if (at < since) {
        older = true;
        continue;
      }
      out.push({
        did: it.post.author.did,
        handle: it.post.author.handle,
        uri: it.post.uri,
        text: it.post.record.text ?? '',
        createdAt: at,
        langs: it.post.record.langs,
      });
    }
    if (older || !r.cursor || !r.feed.length) break;
    cursor = r.cursor;
  }
  return out.slice(0, max);
}

/** English only for v1. Posts without langs are kept (many clients omit it). */
export const isEnglish = (langs?: string[]) =>
  !langs?.length || langs.some((l) => l.toLowerCase().startsWith('en'));
