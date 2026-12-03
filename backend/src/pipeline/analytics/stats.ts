/** Small, dependency-free statistics the analytics charts share. All pure. */

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Median absolute deviation, scaled (x1.4826) to estimate a standard deviation. */
export function madSigma(xs: number[]): number | null {
  const m = median(xs);
  if (m === null) return null;
  return 1.4826 * (median(xs.map((x) => Math.abs(x - m))) ?? 0);
}

export function sum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

/** Counts to shares (all zeros stay zeros). */
export function shares(counts: number[]): number[] {
  const t = sum(counts);
  return t > 0 ? counts.map((c) => c / t) : counts.map(() => 0);
}

/** Total variation distance between two distributions: 0 (same) .. 1 (disjoint). */
export function tvd(p: number[], q: number[]): number {
  let d = 0;
  for (let i = 0; i < p.length; i++) d += Math.abs(p[i] - q[i]);
  return d / 2;
}

/** Jensen-Shannon divergence in bits: 0 (same) .. 1 (disjoint). */
export function jsd(p: number[], q: number[]): number {
  const kl = (a: number[], m: number[]) => {
    let s = 0;
    for (let i = 0; i < a.length; i++)
      if (a[i] > 0) s += a[i] * Math.log2(a[i] / m[i]);
    return s;
  };
  const m = p.map((x, i) => (x + q[i]) / 2);
  return (kl(p, m) + kl(q, m)) / 2;
}

/** ln(Gamma(x)), Lanczos approximation. */
function lnGamma(x: number): number {
  const c = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5,
  ];
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const cj of c) ser += cj / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

/** Upper regularised incomplete gamma Q(a, x). */
function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  if (x < a + 1) {
    // series for P, then 1 - P
    let ap = a;
    let del = 1 / a;
    let s = del;
    for (let n = 0; n < 300; n++) {
      ap++;
      del *= x / ap;
      s += del;
      if (Math.abs(del) < Math.abs(s) * 1e-12) break;
    }
    return 1 - s * Math.exp(-x + a * Math.log(x) - lnGamma(a));
  }
  // continued fraction for Q
  let b = x + 1 - a;
  let c = 1 / 1e-300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 300; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return Math.exp(-x + a * Math.log(x) - lnGamma(a)) * h;
}

/** Survival function of the chi-square distribution: P(X >= chi2). */
export function chi2Survival(chi2: number, df: number): number {
  if (df <= 0) return 1;
  return Math.min(1, Math.max(0, gammaQ(df / 2, chi2 / 2)));
}

/**
 * Chi-square test of homogeneity for two count vectors over the same categories
 * (2 x k contingency table). Categories empty in both are skipped.
 */
export function chi2Homogeneity(
  a: number[],
  b: number[],
): { chi2: number; df: number; p: number } | null {
  const na = sum(a);
  const nb = sum(b);
  if (na === 0 || nb === 0) return null;
  let chi2 = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    const col = a[i] + b[i];
    if (col === 0) continue;
    k++;
    const ea = (col * na) / (na + nb);
    const eb = (col * nb) / (na + nb);
    chi2 += (a[i] - ea) ** 2 / ea + (b[i] - eb) ** 2 / eb;
  }
  const df = k - 1;
  if (df < 1) return null;
  return { chi2, df, p: chi2Survival(chi2, df) };
}

/** Two-proportion z for share growth: (x1/n1) vs (x0/n0). Positive: the share rose. */
export function proportionZ(x1: number, n1: number, x0: number, n0: number) {
  if (n1 === 0 || n0 === 0) return 0;
  const p = (x1 + x0) / (n1 + n0);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n0));
  return se === 0 ? 0 : (x1 / n1 - x0 / n0) / se;
}
