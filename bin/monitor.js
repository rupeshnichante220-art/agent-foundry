#!/usr/bin/env node
// Tiny live monitor (lowest-weighted criterion, so deliberately simple).
//   node bin/monitor.js [runsDir]   ->  http://localhost:8787
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/config.js';

const runs = path.resolve(process.argv[2] || path.join(ROOT, 'runs'));
const latest = () => {
  try {
    return fs.readdirSync(runs).filter((d) => d.startsWith('run-')).sort().map((d) => path.join(runs, d)).at(-1);
  } catch {
    return null;
  }
};
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
const tail = (f, n) => {
  try {
    return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(-n).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

const PAGE = `<!doctype html><meta charset=utf-8><title>Software Factory</title>
<style>body{font:14px system-ui;margin:24px;max-width:1000px}h1{font-size:20px}.bar{background:#e5e7eb;border-radius:6px;height:14px}
.bar i{display:block;height:14px;border-radius:6px;background:#2563eb}table{border-collapse:collapse;width:100%}td,th{padding:4px 8px;border-bottom:1px solid #eee;text-align:left}
.done{color:#15803d}.blocked{color:#b91c1c}.in_progress{color:#2563eb}code{font-size:12px}.k{display:inline-block;margin-right:20px}</style>
<h1>Software Factory <small id=run></small></h1><div class=bar><i id=bar style="width:0"></i></div><p id=kpi></p>
<h3>Tasks</h3><table id=tasks></table><h3>Human interventions: <span id=hum>0</span></h3><h3>Recent events</h3><table id=ev></table>
<script>
async function tick(){const s=await (await fetch('/api')).json();if(!s.status)return;const st=s.status;
run.textContent=st.runId+' - '+st.stage;bar.style.width=st.percentComplete+'%';
kpi.innerHTML=['percentComplete','totalCost','totalTokens','commits'].map(k=>'<span class=k>'+k+': <b>'+st[k]+'</b></span>').join('')+'<span class=k>tests: <b>'+st.tests.passing+' pass / '+st.tests.failing+' fail / '+st.tests.written+' new</b></span><span class=k>elapsed: <b>'+st.elapsedSeconds+'s</b></span>';
tasks.innerHTML=st.tasks.map(t=>'<tr><td>'+t.id+'</td><td>'+t.title+'</td><td class='+t.status+'>'+t.status+'</td></tr>').join('');
hum.textContent=st.humanInterventions;
ev.innerHTML=s.events.reverse().map(e=>'<tr><td>'+e.ts.slice(11,19)+'</td><td>'+e.type+'</td><td><code>'+JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k])=>k!='ts'&&k!='type'))).slice(0,140)+'</code></td></tr>').join('')}
tick();setInterval(tick,2000)</script>`;

http
  .createServer((req, res) => {
    if (req.url === '/api') {
      const d = latest();
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(d ? { status: readJson(path.join(d, 'status.json')), events: tail(path.join(d, 'events.jsonl'), 25) } : {}));
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
  })
  .listen(8787, () => console.log(`monitor on http://localhost:8787 (watching ${runs})`));
