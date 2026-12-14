/** Plain-text table of a search result, for the terminal. */
import type { SearchResult } from './search.ts';

const pad = (s: string, n: number) =>
  s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
const cut = (s: string, n: number) =>
  s.length <= n ? s : s.slice(0, Math.max(0, n - 1)) + '…';

export function formatTable(
  r: SearchResult,
  urls: boolean,
  width = 120,
): string {
  const s = r.settings;
  const lines = [
    `question: ${r.question}`,
    `topic:    ${r.topic}   window: ${r.days} day${r.days === 1 ? '' : 's'}   ` +
      `candidates: ${r.candidates}   (hamming <= ${s.hammingMax}, k ${s.k}, min cosine ${s.minCosine ?? 'off'})`,
    '',
  ];
  if (!r.results.length) {
    lines.push(
      r.candidates
        ? 'no headline reaches the minimum cosine; lower --min-cosine'
        : 'no headlines within the Hamming cutoff; raise --hamming, widen --days, or wait for embeddings (`corpus stats`)',
    );
  } else {
    // # cos ham date n source, two spaces, then the title takes the rest of the line
    const fixed = 3 + 1 + 6 + 1 + 4 + 1 + 11 + 1 + 3 + 1 + 20 + 2;
    const tw = Math.max(30, width - fixed);
    lines.push(
      `${pad('#', 3)} ${pad('cos', 6)} ${pad('ham', 4)} ${pad('date (UTC)', 11)} ${pad('n', 3)} ${pad('source', 20)}  title`,
    );
    for (const h of r.results) {
      const d = h.published_at.slice(5, 16).replace('T', ' ');
      lines.push(
        `${pad(String(h.n), 3)} ${pad(h.cosine.toFixed(4), 6)} ${pad(String(h.hamming), 4)} ${pad(d, 11)} ${pad(String(h.copies), 3)} ${pad(cut(h.source, 20), 20)}  ${cut(h.title, tw)}`,
      );
      if (urls) lines.push(`${' '.repeat(fixed - 2)}  ${h.url}`);
    }
  }
  return lines.join('\n') + '\n';
}
