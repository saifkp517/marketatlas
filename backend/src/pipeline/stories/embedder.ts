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
