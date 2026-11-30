/**
 * Domain versions (a second domain) and the incident CSV against Postgres (needs TEST_DATABASE_URL,
 * see test-db.ts).
 */
import { dueArticles, labelArticles } from '../labels/labeler';
import { getDomain, saveDomain, validateDomain } from '../labels/domain';
import { systemPrompt } from '../labels/jev';
import type {
  ClassifierInput,
  DomainDef,
  HeadlineClassifier,
} from '../labels/types';
import { createTestDb, sqlDescribe } from '../test-db';
import { makeStory } from '../test-data';
import { CSV_COLUMNS, incidentsCsv } from './csv';
import { runStorylines } from './storylines';

sqlDescribe('incident CSV (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('csv')));
  afterAll(() => db.close());

  const now = new Date('2026-11-20T03:30:00Z');
  const h = (n: number) => new Date(now.getTime() - n * 3_600_000);

  it('exports one row per incident story with the agreed columns', async () => {
    const p = await db.project();
    const a = await makeStory(db.pool, p, h(50), ['navy', 'tanker co'], {
      title: 'Navy seizes tanker, crew "detained"',
      url: 'https://x.com/a?x=1,2',
      confidence: 0.82,
    });
    const b = await makeStory(
      db.pool,
      p,
      h(20),
      ['navy', 'tanker co', 'port'],
      { title: '=SUM(1,2) headline' },
    );
    const c = await makeStory(db.pool, p, h(10), ['navy', 'tanker co'], {
      label: 'commentary',
    });
    const d = await makeStory(db.pool, p, h(9), ['elsewhere'], {
      label: 'incident',
    });
    for (let i = 0; i < 20; i++)
      await makeStory(db.pool, p, h(30 + i), [`org${i}`, `org${i}b`], {
        label: null,
      });
    await runStorylines(db.pool, p, now);
    // d was merged into b (as the nightly merge does): one incident, not two
    await db.pool.query(
      `UPDATE stories SET status = 'merged', merged_into = $1 WHERE id = $2`,
      [b, d],
    );
    await db.pool.query(
      `UPDATE article SET story_id = $1 WHERE story_id = $2`,
      [b, d],
    );

    const csv = await incidentsCsv(db.pool, p);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      'story_id,storyline_id,first_seen,label,reason,confidence,label_source,model_version,founding_headline,url,article_count,dup_count',
    );
    expect(CSV_COLUMNS).toHaveLength(12);
    expect(lines).toHaveLength(3); // header, a, b (c is commentary, d was merged into b)
    const { rows: line } = await db.pool.query(
      `SELECT storyline_id FROM storyline_story WHERE story_id = $1 AND removed_at IS NULL`,
      [a],
    );
    expect(lines[1]).toBe(
      [
        a,
        line[0].storyline_id,
        h(50).toISOString(),
        'incident',
        'other',
        '0.82',
        'model',
        'm1',
        '"Navy seizes tanker, crew ""detained"""',
        '"https://x.com/a?x=1,2"',
        '1',
        '0',
      ].join(','),
    );
    expect(lines[2].startsWith(b + ',')).toBe(true);
    expect(lines[2]).toContain('"\'=SUM(1,2) headline"'); // formula guard
    expect(csv).not.toContain(c);
    expect(csv).not.toContain(d);
  });
});

/** A classifier that records what it was asked and calls everything an incident. */
function stub(): HeadlineClassifier & { seen: ClassifierInput[] } {
  const seen: ClassifierInput[] = [];
  return {
    name: 'stub',
    modelVersion: 'stub-1',
    batchSize: 10,
    seen,
    async classify(inputs) {
      seen.push(...inputs);
      return inputs.map(() => ({
        label: 'incident',
        reason: 'other',
        confidence: 0.9,
      }));
    },
  };
}

sqlDescribe('domain versions and a second domain (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('domain')));
  afterAll(() => db.close());

  const at = new Date('2026-11-20T00:00:00Z');
  const tech: DomainDef = {
    version: 1,
    domain: 'tech',
    incidentDef:
      'A product launch, outage, breach, acquisition or regulatory action that happened.',
    commentaryDef: 'Opinion, reviews, rumours, previews and market commentary.',
  };

  it('labels a tech project under its own domain; a new version does not relabel', async () => {
    const p = await db.project();
    expect(await getDomain(db.pool, p)).toBeNull();
    const v1 = await saveDomain(db.pool, p, validateDomain(tech), null);
    expect(v1).toMatchObject({ version: 1, domain: 'tech', staleLabels: 0 });
    await makeStory(db.pool, p, at, ['acme'], {
      title: 'Acme confirms data breach',
      label: null,
    });

    const c1 = stub();
    const s1 = await labelArticles(db.pool, c1, p);
    expect(s1.labeled).toBe(1);
    // the prompt the classifier builds is the tech one
    expect(c1.seen[0].domain).toMatchObject({ domain: 'tech', version: 1 });
    expect(systemPrompt(c1.seen[0].domain)).toContain(
      'for a tech monitoring product',
    );
    expect(systemPrompt(c1.seen[0].domain)).toContain('outage, breach');
    const { rows: l1 } = await db.pool.query(
      `SELECT domain_version, classifier, model_version FROM article_label WHERE project_id = $1`,
      [p],
    );
    expect(l1).toEqual([
      { domain_version: 1, classifier: 'stub', model_version: 'stub-1' },
    ]);

    // version 2 of the definition: appended, the old row stays, and nothing is due again
    const v2 = await saveDomain(
      db.pool,
      p,
      validateDomain({
        ...tech,
        incidentDef: tech.incidentDef + ' Also layoffs.',
      }),
      null,
    );
    expect(v2.version).toBe(2);
    expect(v2.staleLabels).toBe(1); // one label still from version 1
    expect(await dueArticles(db.pool, p, 10)).toHaveLength(0);
    const { rows: versions } = await db.pool.query(
      `SELECT version FROM project_domain WHERE project_id = $1 ORDER BY version`,
      [p],
    );
    expect(versions.map((r) => r.version)).toEqual([1, 2]);

    // a new headline is labeled under version 2; the first keeps version 1
    await makeStory(db.pool, p, new Date(at.getTime() + 3_600_000), ['bolt'], {
      title: 'Bolt launches payments API',
      label: null,
    });
    const c2 = stub();
    await labelArticles(db.pool, c2, p);
    expect(c2.seen).toHaveLength(1);
    expect(c2.seen[0].domain.version).toBe(2);
    const { rows: l2 } = await db.pool.query(
      `SELECT a.title, l.domain_version FROM article_label l JOIN article a
         ON a.project_id = l.project_id AND a.gkg_record_id = l.gkg_record_id
        WHERE l.project_id = $1 ORDER BY a.ts`,
      [p],
    );
    expect(l2.map((r) => r.domain_version)).toEqual([1, 2]);
    expect((await getDomain(db.pool, p))?.staleLabels).toBe(1);

    // relabel is the explicit way: appends rows, never edits
    const c3 = stub();
    await labelArticles(db.pool, c3, p, { relabel: true });
    expect(c3.seen).toHaveLength(2);
    expect((await getDomain(db.pool, p))?.staleLabels).toBe(0);
    const { rows: n } = await db.pool.query(
      `SELECT count(*)::int AS n FROM article_label WHERE project_id = $1`,
      [p],
    );
    expect(n[0].n).toBe(4);
  });

  it('rejects an incomplete definition', () => {
    expect(() =>
      validateDomain({ domain: 'tech', incidentDef: '', commentaryDef: 'x' }),
    ).toThrow(/required/);
    expect(() =>
      validateDomain({
        domain: 'x'.repeat(61),
        incidentDef: 'a',
        commentaryDef: 'b',
      }),
    ).toThrow(/60/);
  });
});
