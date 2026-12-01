/**
 * Readers for the 15-day Hormuz dataset (experiments/hormuz-15d): CSV, Postgres array
 * literals and a float32 .npy matrix. Pure, no dependencies. Used by scripts/hormuz-replay.ts.
 */

/** RFC 4180 CSV with a header row: quoted fields, "" escapes, newlines inside quotes. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [head, ...body] = rows;
  return body.map((r) =>
    Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])),
  );
}

/** A one-dimensional Postgres array literal: {a,"b, c",NULL}. NULL elements are dropped. */
export function parsePgArray(lit: string): string[] {
  const s = lit.trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return [];
  const out: string[] = [];
  let i = 1;
  while (i < s.length - 1) {
    if (s[i] === '"') {
      let v = '';
      i++;
      while (s[i] !== '"') {
        if (s[i] === '\\') i++;
        v += s[i++];
      }
      i++; // closing quote
      out.push(v);
    } else {
      let j = i;
      while (j < s.length - 1 && s[j] !== ',') j++;
      const v = s.slice(i, j);
      if (v !== 'NULL') out.push(v);
      i = j;
    }
    if (s[i] === ',') i++;
  }
  return out;
}

/** A little-endian float32 .npy file (format 1.x) as rows of `cols` numbers. */
export function parseNpyF32(buf: Buffer): number[][] {
  if (buf.subarray(0, 6).toString('latin1') !== '\x93NUMPY')
    throw new Error('not a .npy file');
  const headLen = buf[6] === 1 ? buf.readUInt16LE(8) : buf.readUInt32LE(8);
  const start = (buf[6] === 1 ? 10 : 12) + headLen;
  const head = buf.subarray(start - headLen, start).toString('latin1');
  if (!/'descr':\s*'<f4'/.test(head) || /'fortran_order':\s*True/.test(head))
    throw new Error(`unsupported .npy header: ${head.trim()}`);
  const shape = /'shape':\s*\((\d+),\s*(\d+)\)/.exec(head);
  if (!shape) throw new Error(`no 2-D shape in .npy header: ${head.trim()}`);
  const [rows, cols] = [Number(shape[1]), Number(shape[2])];
  const out: number[][] = [];
  for (let r = 0; r < rows; r++) {
    const v = new Array<number>(cols);
    for (let c = 0; c < cols; c++)
      v[c] = buf.readFloatLE(start + (r * cols + c) * 4);
    out.push(v);
  }
  return out;
}

const SLICE_MS = 15 * 60_000;
/** Start of the 15-minute GDELT slice a time falls in. */
export const sliceOf = (t: Date) =>
  new Date(Math.floor(t.getTime() / SLICE_MS) * SLICE_MS);
/** Every slice start from `first` to `last`, both included. */
export function sliceRange(first: Date, last: Date): Date[] {
  const out: Date[] = [];
  for (let t = sliceOf(first).getTime(); t <= last.getTime(); t += SLICE_MS)
    out.push(new Date(t));
  return out;
}
/** Last instant of the UTC day a time falls in. The nightly run uses it as "now", so the
 *  daily rows carry the day of the news they summarise, not the next day's date. */
export const endOfDay = (t: Date) =>
  new Date(
    Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1) - 1,
  );
