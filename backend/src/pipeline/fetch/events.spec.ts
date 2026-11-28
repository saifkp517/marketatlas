/**
 * GDELT Mentions / Events: parsers (real lines from the 20261128174500 files), the streaming
 * unzip, and the slice linking (SQL tests, need TEST_DATABASE_URL).
 */
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { deflateRawSync } from 'node:zlib';
import { createTestDb, sqlDescribe } from '../test-db';
import { eventIdOf, linkSlice, parseEvent, parseMention } from './events';
import { eventsUrl, mentionsUrl } from './gdelt';
import { textLines, zipLines } from './stream';
import type { OpenLines } from './stream';

// Real lines from GDELT 2.0 files 20261128174500.mentions.CSV / .export.CSV (same event).
const URL1 =
  'https://www.wgcu.org/human-interest/2026-11-28/celebration-of-life-service-planned-dec-6-to-honor-stokes-knox-family-members';
const MENTION = `1335477323\t20261128174500\t20261128174500\t1\twgcu.org\t${URL1}\t7\t913\t1058\t1199\t0\t10\t2154\t2.41935483870968\t\t`;
const EVENT = `1335477323\t20261127\t202611\t2026\t2026.8959\tCVL\tHUNTER\t\t\t\t\t\tCVL\t\t\tUSA\tUNITED STATES\tUSA\t\t\t\t\t\t\t\t0\t042\t042\t04\t1\t1.9\t1\t1\t1\t2.41935483870968\t3\tGulf Of Mexico, Louisiana, United States\tUS\tUSLA\tLA057\t29.1869\t-89.9367\t558730\t3\tGulf Of Mexico, Louisiana, United States\tUS\tUSLA\t\t29.1869\t-89.9367\t558730\t3\tGulf Of Mexico, Louisiana, United States\tUS\tUSLA\t\t29.1869\t-89.9367\t558730\t20261128174500\t${URL1}`;

describe('mentions and events parsers', () => {
  it('reads a Mentions line: event id, URL, confidence', () => {
    expect(parseMention(MENTION)).toEqual({
      eventId: 1335477323,
      eventStamp: '20261128174500',
      url: URL1,
      confidence: 10,
    });
  });

  it('skips non-web mentions and short lines', () => {
    const citation = MENTION.split('\t');
    citation[3] = '2';
    expect(parseMention(citation.join('\t'))).toBeNull();
    expect(parseMention('1\t2\t3')).toBeNull();
    expect(parseMention('')).toBeNull();
  });

  it('reads an Events line at the 61-column GDELT 2.0 layout', () => {
    expect(EVENT.split('\t')).toHaveLength(61);
    expect(eventIdOf(EVENT)).toBe(1335477323);
    expect(parseEvent(EVENT)).toEqual({
      globalEventId: 1335477323,
      eventDate: '2026-11-27',
      actor1Name: 'HUNTER',
      actor1Country: null,
      actor1Type: 'CVL',
      actor2Name: 'UNITED STATES',
      actor2Country: 'USA',
      actor2Type: null,
      eventCode: '042',
      eventBaseCode: '042',
      eventRootCode: '04',
      quadClass: 1,
      goldstein: 1.9,
      numMentions: 1,
      numSources: 1,
      numArticles: 1,
      avgTone: 2.41935483870968,
      actionGeoName: 'Gulf Of Mexico, Louisiana, United States',
      actionGeoCountry: 'US',
      actionGeoLat: 29.1869,
      actionGeoLon: -89.9367,
    });
  });

  it('rejects a line of the wrong shape and a bad date becomes null', () => {
    expect(parseEvent(EVENT.split('\t').slice(0, 58).join('\t'))).toBeNull();
    const c = EVENT.split('\t');
    c[1] = '20261399';
    expect(parseEvent(c.join('\t'))?.eventDate).toBeNull();
  });
});

// ------------------------------------------------------------------ streaming
/** One-file zip. `descriptor`: sizes zero in the local header + flag bit 3 (streamed zips). */
function zipOf(data: Buffer, descriptor = false): Buffer {
  const comp = deflateRawSync(data);
  const name = Buffer.from('x.csv');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(descriptor ? 8 : 0, 6);
  local.writeUInt16LE(8, 8);
  if (!descriptor) {
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
  }
  local.writeUInt16LE(name.length, 26);
  const tail = Buffer.alloc(46 + 22 + name.length, 0x41); // stands in for the central directory
  return Buffer.concat([local, name, comp, tail]);
}
const chunked = (b: Buffer, n: number) =>
  Readable.from(
    (function* () {
      for (let i = 0; i < b.length; i += n) yield b.subarray(i, i + n);
    })(),
  );
const collect = async (it: AsyncIterable<string>) => {
  const out: string[] = [];
  for await (const l of it) out.push(l);
  return out;
};

describe('streaming unzip', () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `row${i}\tcafé ${i}`);
  const data = Buffer.from(lines.join('\n') + '\n');

  it.each([false, true])(
    'streams lines in tiny chunks (data descriptor: %s)',
    async (descriptor) => {
      const out = await collect(zipLines(chunked(zipOf(data, descriptor), 37)));
      expect(out).toEqual(lines);
    },
  );

  it('keeps a multi-byte character that is split across chunks', async () => {
    const out = await collect(textLines(chunked(Buffer.from('é\nü\n'), 1)));
    expect(out).toEqual(['é', 'ü']);
  });

  it('fails on something that is not a zip', async () => {
    await expect(
      collect(zipLines(chunked(Buffer.from('<html>nope</html>'.repeat(5)), 9))),
    ).rejects.toThrow(/not a zip/);
  });
});

// ------------------------------------------------------------------ slice linking
sqlDescribe('linkSlice (Postgres)', () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    t = await createTestDb('ma_events');
  }, 60_000);
  afterAll(() => t.close());

  const S1 = '20261128120000';
  const S0 = '20261128113000'; // an earlier slice

  async function article(
    p: string,
    stamp: string,
    url: string,
    id = `${stamp}-${randomUUID().slice(0, 6)}`,
  ) {
    await t.pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs)
       VALUES ($1, $2, $3, now(), 's.com', $4, 'title', '{}', '{}', '{}', '{}')`,
      [p, id, stamp, url],
    );
    return id;
  }
  const mention = (id: number, url: string, conf = 50, eventStamp = S1) =>
    MENTION.split('\t')
      .map((v, i) =>
        i === 0
          ? String(id)
          : i === 1
            ? eventStamp
            : i === 5
              ? url
              : i === 11
                ? String(conf)
                : v,
      )
      .join('\t');
  const event = (id: number, root = '04') =>
    EVENT.split('\t')
      .map((v, i) => (i === 0 ? String(id) : i === 28 ? root : v))
      .join('\t');

  /** Fake GDELT: url -> lines (missing key = 404, Error = throws). */
  function fake(files: Record<string, string[] | Error>) {
    const opened: string[] = [];
    const open: OpenLines = async (url) => {
      opened.push(url);
      const f = files[url];
      if (f instanceof Error) throw f;
      return f ? Readable.from(f) : null;
    };
    return { open, opened };
  }
  const count = async (sql: string, ...args: unknown[]) =>
    (await t.pool.query(sql, args)).rows[0].n as number;

  it('links a mention to the kept article with that URL and stores only that event', async () => {
    const p = await t.project();
    const other = await t.project();
    const a = await article(p, S1, 'https://x.com/kept');
    await article(other, S1, 'https://x.com/other-project');
    const { open } = fake({
      [mentionsUrl(S1)]: [
        mention(101, 'https://x.com/kept', 30),
        mention(101, 'https://x.com/kept', 80), // another sentence: best confidence wins
        mention(102, 'https://x.com/not-ours'),
        mention(103, 'https://x.com/other-project'),
      ],
      [eventsUrl(S1)]: [event(101), event(102), event(103)],
    });
    const r = await linkSlice(t.pool, { projectId: p, stamp: S1, open });
    expect(r).toMatchObject({
      mentions: 'ok',
      events: 'ok',
      links: 1,
      eventsStored: 1,
    });
    const links = await t.pool.query(
      `SELECT article_id, global_event_id::int AS e, confidence FROM article_event WHERE project_id = $1`,
      [p],
    );
    expect(links.rows).toEqual([{ article_id: a, e: 101, confidence: 80 }]);
    const ev = await t.pool.query(
      `SELECT global_event_id::int AS id, event_root_code FROM gdelt_event WHERE global_event_id IN (101, 102, 103)`,
    );
    expect(ev.rows).toEqual([{ id: 101, event_root_code: '04' }]);
    // the same slice again changes nothing
    await linkSlice(t.pool, { projectId: p, stamp: S1, open });
    expect(
      await count(
        `SELECT count(*)::int n FROM article_event WHERE project_id = $1`,
        p,
      ),
    ).toBe(1);
  });

  it('matches only articles of the last 72 hours up to the slice', async () => {
    const p = await t.project();
    await article(p, '20261125100000', 'https://x.com/old'); // more than 72h before S1
    await article(p, '20261128123000', 'https://x.com/later'); // after the slice
    const { open, opened } = fake({
      [mentionsUrl(S1)]: [
        mention(111, 'https://x.com/old'),
        mention(112, 'https://x.com/later'),
      ],
      [eventsUrl(S1)]: [event(111), event(112)],
    });
    const r = await linkSlice(t.pool, { projectId: p, stamp: S1, open });
    expect(r.links).toBe(0);
    expect(opened).not.toContain(eventsUrl(S1)); // nothing wanted: no download
  });

  it('an event from an earlier slice: link now, row filled when that slice is read (pending)', async () => {
    const p = await t.project();
    const a = await article(p, S1, 'https://x.com/follow-up');
    // newest-first backfill: S1 is read first. Its mention is of event 201, first recorded in S0.
    const first = fake({
      [mentionsUrl(S1)]: [mention(201, 'https://x.com/follow-up', 70, S0)],
      [eventsUrl(S1)]: [event(999)], // 201 is not in this file
    });
    const r1 = await linkSlice(t.pool, {
      projectId: p,
      stamp: S1,
      open: first.open,
    });
    expect(r1).toMatchObject({ links: 1, eventsStored: 0, pendingAdded: 1 });
    expect(
      await count(
        `SELECT count(*)::int n FROM gdelt_event WHERE global_event_id = 201`,
      ),
    ).toBe(0);
    expect(
      await count(
        `SELECT count(*)::int n FROM gdelt_event_pending WHERE global_event_id = 201 AND event_stamp = $1`,
        S0,
      ),
    ).toBe(1);
    expect(
      await count(
        `SELECT count(*)::int n FROM article_event WHERE project_id = $1 AND article_id = $2`,
        p,
        a,
      ),
    ).toBe(1);

    // then S0 is read: its Events file has 201 (no mention of ours in S0 needed)
    const second = fake({
      [mentionsUrl(S0)]: ['garbage'],
      [eventsUrl(S0)]: [event(201, '19'), event(202)],
    });
    const r2 = await linkSlice(t.pool, {
      projectId: p,
      stamp: S0,
      open: second.open,
    });
    expect(r2).toMatchObject({ eventsStored: 1, pendingResolved: 1 });
    const ev = await t.pool.query(
      `SELECT event_root_code FROM gdelt_event WHERE global_event_id IN (201, 202)`,
    );
    expect(ev.rows).toEqual([{ event_root_code: '19' }]); // 202 has no link: not stored
    expect(
      await count(
        `SELECT count(*)::int n FROM gdelt_event_pending WHERE global_event_id = 201`,
      ),
    ).toBe(0);
  });

  it('looks for a pending id only in the Events file of its own slice', async () => {
    const p = await t.project();
    await t.pool.query(
      `INSERT INTO gdelt_event_pending (global_event_id, event_stamp) VALUES (351, $1), (352, $2)`,
      [S0, S1],
    );
    const { open } = fake({ [eventsUrl(S0)]: [event(351), event(352)] });
    await linkSlice(t.pool, { projectId: p, stamp: S0, open });
    const stored = await t.pool.query(
      `SELECT global_event_id::int AS id FROM gdelt_event WHERE global_event_id IN (351, 352)`,
    );
    expect(stored.rows).toEqual([{ id: 351 }]); // 352 belongs to S1's file
  });

  it('forgets pending ids after 72 hours', async () => {
    const p = await t.project();
    await t.pool.query(
      `INSERT INTO gdelt_event_pending (global_event_id, created_at) VALUES (301, now() - interval '73 hours'), (302, now())`,
    );
    const { open } = fake({ [eventsUrl(S0)]: [event(301), event(302)] });
    await linkSlice(t.pool, { projectId: p, stamp: S0, open });
    const stored = await t.pool.query(
      `SELECT global_event_id::int AS id FROM gdelt_event WHERE global_event_id IN (301, 302)`,
    );
    expect(stored.rows).toEqual([{ id: 302 }]);
    expect(
      await count(
        `SELECT count(*)::int n FROM gdelt_event_pending WHERE global_event_id IN (301, 302)`,
      ),
    ).toBe(0);
  });

  it.each([
    ['missing', null],
    ['failing', new Error('HTTP 503')],
  ])(
    'a %s Events file does not fail the slice: links are kept as pending',
    async (_n, bad) => {
      const p = await t.project();
      await article(p, S1, 'https://x.com/e1');
      const warns: string[] = [];
      const { open } = fake({
        [mentionsUrl(S1)]: [mention(401, 'https://x.com/e1')],
        ...(bad ? { [eventsUrl(S1)]: bad } : {}),
      });
      const r = await linkSlice(t.pool, {
        projectId: p,
        stamp: S1,
        open,
        warn: (m) => warns.push(m),
      });
      expect(r.events).toBe(bad ? 'error' : 'missing');
      expect(r).toMatchObject({ links: 1, eventsStored: 0, pendingAdded: 1 });
      expect(
        await count(
          `SELECT count(*)::int n FROM gdelt_event_pending WHERE global_event_id = 401`,
        ),
      ).toBe(1);
      expect(warns.length).toBe(bad ? 1 : 0);
    },
  );

  it('a missing or failing Mentions file does not fail the slice either', async () => {
    const p = await t.project();
    await article(p, S1, 'https://x.com/m1');
    for (const m of [null, new Error('socket hang up')]) {
      const { open } = fake(m ? { [mentionsUrl(S1)]: m } : {});
      const r = await linkSlice(t.pool, { projectId: p, stamp: S1, open });
      expect(r).toMatchObject({ links: 0, eventsStored: 0 });
      expect(r.mentions).toBe(m ? 'error' : 'missing');
    }
  });

  it('a stream that dies half way through Mentions saves nothing from it', async () => {
    const p = await t.project();
    await article(p, S1, 'https://x.com/half');
    const open: OpenLines = async (url) =>
      url === mentionsUrl(S1)
        ? Readable.from(
            (async function* () {
              yield mention(501, 'https://x.com/half');
              throw new Error('connection reset');
            })(),
          )
        : null;
    const r = await linkSlice(t.pool, { projectId: p, stamp: S1, open });
    expect(r.mentions).toBe('error');
    expect(
      await count(
        `SELECT count(*)::int n FROM article_event WHERE project_id = $1`,
        p,
      ),
    ).toBe(0);
  });
});
