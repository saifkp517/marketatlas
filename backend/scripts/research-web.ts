/**
 * THROWAWAY test UI for the researcher (delete when done). Same as research-chat.ts, in a browser.
 *
 *   npx ts-node --transpile-only scripts/research-web.ts   → http://localhost:4321
 */
import '../src/env';
import { createServer } from 'node:http';
import { Pool } from 'pg';
import { research } from '../src/research/researcher';

const PORT = 4321;
const PROJECT = 'Strait of Hormuz (replay 2026-11-13..29)';

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c default_transaction_read_only=on' });
  const { rows } = await pool.query(`SELECT id, name FROM project WHERE name = $1 AND archived_at IS NULL LIMIT 1`, [PROJECT]);
  if (!rows[0]) throw new Error(`project not found: ${PROJECT}`);
  const projectId: string = rows[0].id;

  createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(PAGE.replace('__NAME__', rows[0].name));
    }
    if (req.method === 'POST' && req.url === '/ask') {
      let body = '';
      for await (const c of req) body += c;
      const { question, history } = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const send = (o: unknown) => res.write(JSON.stringify(o) + '\n');
      const t0 = Date.now();
      try {
        const r = await research({ pool, projectId }, question, {
          history,
          onStep: (s) =>
            send({
              step: s.kind === 'tools' ? s.calls!.map((c) => `${c.tool}(${JSON.stringify(c.args)})`).join('; ') : s.kind,
            }),
        });
        send({ done: { answer: r.answer, gaps: r.gaps, sources: r.sources, secs: Math.round((Date.now() - t0) / 1000) } });
      } catch (e) {
        send({ error: (e as Error).message });
      }
      return res.end();
    }
    res.writeHead(404).end();
  }).listen(PORT, () => console.log(`http://localhost:${PORT}`));
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Researcher</title>
<script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>
<style>
body{margin:0;font:16px/1.6 system-ui,sans-serif;background:#f6f6f4;color:#222}
main{max-width:820px;margin:0 auto;padding:24px 20px 140px}
h1{font-size:15px;color:#777;font-weight:500}
.q{background:#222;color:#fff;padding:10px 14px;border-radius:12px;margin:28px 0 12px;margin-left:auto;width:fit-content;max-width:80%}
.a{background:#fff;border:1px solid #e4e4e0;border-radius:12px;padding:6px 22px 14px}
.a table{border-collapse:collapse;font-size:14px}.a td,.a th{border:1px solid #ddd;padding:4px 8px}
.steps{font:12px monospace;color:#999;white-space:pre-wrap;margin:6px 0}
.gaps{font-size:14px;color:#666;border-left:3px solid #ddd;padding-left:10px;margin-top:12px}
sup a{text-decoration:none;color:#2563eb;font-size:11px}
details{font-size:13px;color:#555;margin-top:10px}details li{margin:3px 0}
.meta{font-size:12px;color:#999;margin-top:6px}
form{position:fixed;bottom:0;left:0;right:0;background:#f6f6f4;padding:14px;border-top:1px solid #e4e4e0}
form div{max-width:820px;margin:0 auto;display:flex;gap:8px}
textarea{flex:1;font:inherit;padding:10px;border-radius:10px;border:1px solid #ccc;resize:none}
button{padding:0 16px;border-radius:10px;border:0;background:#222;color:#fff;cursor:pointer}
</style></head><body><main><h1>MarketAtlas researcher · __NAME__ <button id="new" style="float:right;padding:4px 10px">New chat</button></h1><div id="log"></div></main>
<form id="f"><div><textarea id="t" rows="2" placeholder="Ask a question… (Enter to send)"></textarea><button>Ask</button></div></form>
<script>
let history=[];
const log=document.getElementById('log'),t=document.getElementById('t');
const esc=s=>s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
document.getElementById('new').onclick=()=>{history=[];log.innerHTML=''};
t.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();document.getElementById('f').requestSubmit()}};
document.getElementById('f').onsubmit=async e=>{
  e.preventDefault();const question=t.value.trim();if(!question)return;t.value='';
  log.insertAdjacentHTML('beforeend','<div class="q">'+esc(question)+'</div>');
  const box=document.createElement('div');box.className='a';box.innerHTML='<div class="steps">thinking…</div>';log.appendChild(box);
  box.scrollIntoView({block:'end'});
  const res=await fetch('/ask',{method:'POST',body:JSON.stringify({question,history})});
  const rd=res.body.getReader(),dec=new TextDecoder();let buf='';const steps=box.querySelector('.steps');steps.textContent='';
  for(;;){const {value,done}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});
    let i;while((i=buf.indexOf('\\n'))>=0){const m=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);
      if(m.step)steps.textContent+='… '+m.step+'\\n';
      if(m.error)box.insertAdjacentHTML('beforeend','<p style="color:#b00">error: '+esc(m.error)+'</p>');
      if(m.done){const d=m.done,by={};d.sources.forEach(s=>by[s.n]=s);
        const html=marked.parse(d.answer||'(no answer within the step limit)').replace(/\\[(\\d+)\\]/g,(x,n)=>{const s=by[n];
          return s?'<sup><a href="'+s.url+'" target="_blank" title="'+esc((s.outlet||'')+' · '+s.date+' · '+s.title).replace(/"/g,'&quot;')+'">['+n+']</a></sup>':x});
        steps.style.display='none';
        box.insertAdjacentHTML('beforeend',html+(d.gaps?'<div class="gaps"><b>Gaps:</b> '+esc(d.gaps)+'</div>':'')
          +'<details><summary>'+d.sources.length+' sources</summary><ol>'+d.sources.map(s=>'<li value="'+s.n+'">'+esc(s.date+' '+(s.outlet||'')+' · ')+'<a href="'+s.url+'" target="_blank">'+esc(s.title)+'</a></li>').join('')+'</ol></details>'
          +'<div class="meta">'+d.secs+'s · <a href="#" onclick="this.closest(\\'.a\\').querySelector(\\'.steps\\').style.display=\\'block\\';return false">show steps</a></div>');
        if(d.answer)history.push({question,answer:d.answer});}
    }}
};
</script></body></html>`;

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
