/** Float32 vector helpers for unit title embeddings. Pure. */

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function addInto(acc: Float32Array, v: Float32Array): void {
  for (let i = 0; i < acc.length; i++) acc[i] += v[i];
}

export function norm(v: Float32Array): number {
  return Math.sqrt(dot(v, v));
}

/** v / |v|, or null for a zero vector. */
export function unitOf(v: Float32Array): Float32Array | null {
  const n = norm(v);
  if (n === 0) return null;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/**
 * Running sum of unit vectors. For unit members m_i with sum S, the centroid is S/|S| and the
 * mean cosine of the members to it (coherence) is exactly |S| / n.
 */
export class VecSum {
  readonly sum: Float32Array;
  n = 0;
  constructor(dim: number) {
    this.sum = new Float32Array(dim);
  }
  add(v: Float32Array) {
    addInto(this.sum, v);
    this.n++;
  }
  centroid(): Float32Array | null {
    return this.n ? unitOf(this.sum) : null;
  }
  coherence(): number | null {
    return this.n ? norm(this.sum) / this.n : null;
  }
}
