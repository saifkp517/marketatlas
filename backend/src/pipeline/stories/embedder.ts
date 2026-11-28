import { EMBED_DIM } from './vectors';

export interface Embedder {
  embed(titles: string[]): Promise<number[][]>;
}

/** Client for the Python sidecar (backend/python-scripts/sampler/api.py): POST /embed. */
export class HttpEmbedder implements Embedder {
  constructor(
    private readonly url = process.env.EMBED_URL ?? 'http://127.0.0.1:8002',
    private readonly timeoutMs = 120_000,
  ) {}

  async embed(titles: string[]): Promise<number[][]> {
    if (!titles.length) return [];
    const res = await fetch(`${this.url}/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ titles }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`embedder: HTTP ${res.status}`);
    const { vectors } = (await res.json()) as { vectors: number[][] };
    if (
      !Array.isArray(vectors) ||
      vectors.length !== titles.length ||
      vectors.some((v) => v.length !== EMBED_DIM)
    )
      throw new Error('embedder: unexpected response shape');
    return vectors;
  }
}

/**
 * OpenAI embeddings API. `dimensions` shortens text-embedding-3-small to EMBED_DIM (384),
 * so the vector(384) columns stay as they are. Titles are public headlines.
 */
export class OpenAIEmbedder implements Embedder {
  constructor(
    private readonly apiKey = process.env.OPENAI_API_KEY ?? '',
    private readonly model = process.env.OPENAI_EMBED_MODEL ??
      'text-embedding-3-small',
    private readonly timeoutMs = 60_000,
    private readonly doFetch: typeof fetch = fetch,
  ) {}

  async embed(titles: string[]): Promise<number[][]> {
    if (!titles.length) return [];
    const res = await this.doFetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        input: titles.map((t) => t || ' '),
        dimensions: EMBED_DIM,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`openai embeddings: HTTP ${res.status}`);
    const { data } = (await res.json()) as {
      data: { index: number; embedding: number[] }[];
    };
    if (!Array.isArray(data) || data.length !== titles.length)
      throw new Error('openai embeddings: unexpected response shape');
    const out = new Array<number[]>(titles.length);
    for (const d of data) out[d.index] = d.embedding;
    if (out.some((v) => !v || v.length !== EMBED_DIM))
      throw new Error('openai embeddings: unexpected response shape');
    return out;
  }
}

/** OpenAI when OPENAI_API_KEY is set, otherwise the local Python sidecar. */
export function defaultEmbedder(): Embedder {
  return process.env.OPENAI_API_KEY ? new OpenAIEmbedder() : new HttpEmbedder();
}
