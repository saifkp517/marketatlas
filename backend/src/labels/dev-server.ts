/**
 * The dev label routes without the Nest app (no auth, no pipeline workers), for langgraph-lab:
 *   GET  /api/dev/labels?projectId=   → { options, asOf, firstHeadline }
 *   POST /api/dev/labels/:label        { projectId, params } → runLabel result
 * Run from backend/: ts-node src/labels/dev-server.ts   (PORT default 4100, DATABASE_URL from env)
 * Same paths as DevLabelsController, so the lab can point at either.
 */
import { createServer } from 'http';
import { Pool } from 'pg';
import { labelsInfo, runLabel } from './run';

if (process.env.NODE_ENV !== 'dev') throw new Error('dev only: set NODE_ENV=dev');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const port = Number(process.env.PORT ?? 4100);

createServer(async (req, res) => {
  const send = (code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'GET' && url.pathname === '/api/dev/labels')
      return send(200, await labelsInfo(pool, url.searchParams.get('projectId') ?? undefined));
    const m = /^\/api\/dev\/labels\/([A-Za-z0-9_]+)$/.exec(url.pathname);
    if (req.method === 'POST' && m) {
      let raw = '';
      for await (const c of req) raw += c;
      const body = JSON.parse(raw || '{}');
      if (!body.projectId) return send(400, { message: 'projectId is required.' });
      return send(200, await runLabel(pool, body.projectId, m[1], body.params ?? {}));
    }
    send(404, { message: 'not found' });
  } catch (e) {
    send(500, { message: e instanceof Error ? e.message : String(e) });
  }
}).listen(port, () => console.log(`labels dev server on :${port}`));
