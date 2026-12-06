/**
 * Stream a GDELT zip as text lines, without ever holding the file in memory:
 * HTTP body -> local zip header -> raw inflate -> utf8 -> lines. Memory stays at a few chunks
 * (tens of KB), whatever the file size. Used for the GKG, Mentions and Events files.
 */
import { Readable, pipeline } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { createInflateRaw } from 'node:zlib';

const FETCH_TIMEOUT_MS = 180_000;

/**
 * Raw-inflate the first entry of a zip that arrives as chunks. Reads the local file header,
 * then feeds the deflate data on. The compressed size from the header is used to stop early
 * when the zip records it (so the central directory behind the data is never inflated).
 */
export function unzipChunks(src: AsyncIterable<Uint8Array>): Readable {
  async function* compressed(): AsyncGenerator<Buffer> {
    let head = Buffer.alloc(0);
    let need = 30;
    let skip = -1; // header length once known
    let left = Infinity; // compressed bytes still wanted
    for await (const part of src) {
      let chunk = Buffer.from(part.buffer, part.byteOffset, part.byteLength);
      if (skip < 0) {
        head = Buffer.concat([head, chunk]);
        if (head.length < need) continue;
        if (head.readUInt32LE(0) !== 0x04034b50)
          throw new Error('not a zip file');
        const method = head.readUInt16LE(8);
        if (method !== 8) throw new Error(`unsupported zip method ${method}`);
        need = 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
        if (head.length < need) continue;
        const flags = head.readUInt16LE(6);
        const size = head.readUInt32LE(18);
        if (!(flags & 8) && size > 0) left = size; // else: the deflate stream ends itself
        skip = need;
        chunk = head.subarray(skip);
        head = Buffer.alloc(0);
      }
      if (chunk.length > left) chunk = chunk.subarray(0, left);
      left -= chunk.length;
      if (chunk.length) yield chunk;
      if (left <= 0) return;
    }
    if (skip < 0) throw new Error('truncated zip');
  }
  const inflate = createInflateRaw();
  pipeline(Readable.from(compressed(), { objectMode: false }), inflate, () => {
    /* errors surface on `inflate` */
  });
  return inflate;
}

/** utf8 text of a byte stream, split on \n (a trailing \r stays; callers trim as they parse). */
export async function* textLines(
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<string> {
  const dec = new StringDecoder('utf8');
  let rest = '';
  for await (const c of chunks) {
    rest += dec.write(Buffer.from(c.buffer, c.byteOffset, c.byteLength));
    let from = 0;
    for (
      let i = rest.indexOf('\n', from);
      i >= 0;
      i = rest.indexOf('\n', from)
    ) {
      yield rest.slice(from, i);
      from = i + 1;
    }
    rest = rest.slice(from);
  }
  rest += dec.end();
  if (rest) yield rest;
}

/** Lines of a zipped one-file CSV that arrives as chunks. */
export const zipLines = (src: AsyncIterable<Uint8Array>) =>
  textLines(unzipChunks(src));

/** Opens a GDELT file as lines; null when the file does not exist (404). Throws on other errors. */
export type OpenLines = (url: string) => Promise<AsyncIterable<string> | null>;

export const openLines: OpenLines = async (url) => {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 404) {
    await res.body?.cancel();
    return null;
  }
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}`);
  }
  return zipLines(counted(Readable.fromWeb(res.body as never)));
};

/** Compressed bytes read from GDELT by this process; callers diff it around a slice. */
let downloaded = 0;
export const downloadedBytes = () => downloaded;

async function* counted(src: AsyncIterable<Uint8Array>) {
  for await (const chunk of src) {
    downloaded += chunk.byteLength;
    yield chunk;
  }
}
