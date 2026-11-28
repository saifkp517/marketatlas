import { OpenAIEmbedder } from './embedder';
import { EMBED_DIM } from './vectors';

const vec = (x: number) => new Array<number>(EMBED_DIM).fill(x);
const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('OpenAIEmbedder', () => {
  it('asks for 384 dims and returns vectors in input order', async () => {
    let sent:
      { model: string; input: string[]; dimensions: number } | undefined;
    const f = ((_url: string, init: RequestInit) => {
      sent = JSON.parse(init.body as string);
      return reply({
        data: [
          { index: 1, embedding: vec(2) },
          { index: 0, embedding: vec(1) },
        ],
      });
    }) as unknown as typeof fetch;
    const e = new OpenAIEmbedder('k', 'text-embedding-3-small', 1000, f);
    const out = await e.embed(['a', '']);
    expect(sent?.dimensions).toBe(EMBED_DIM);
    expect(sent?.input).toEqual(['a', ' ']);
    expect(out[0][0]).toBe(1);
    expect(out[1][0]).toBe(2);
  });

  it('throws on HTTP errors and wrong shapes, so articles stay unattached and retry', async () => {
    const err = (() => reply({}, 429)) as unknown as typeof fetch;
    await expect(
      new OpenAIEmbedder('k', 'm', 1000, err).embed(['a']),
    ).rejects.toThrow('429');
    const short = (() =>
      reply({
        data: [{ index: 0, embedding: [1, 2] }],
      })) as unknown as typeof fetch;
    await expect(
      new OpenAIEmbedder('k', 'm', 1000, short).embed(['a']),
    ).rejects.toThrow('shape');
  });

  it('sends nothing for an empty batch', async () => {
    const f = jest.fn();
    expect(
      await new OpenAIEmbedder(
        'k',
        'm',
        1000,
        f as unknown as typeof fetch,
      ).embed([]),
    ).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });
});
