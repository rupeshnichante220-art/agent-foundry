#!/usr/bin/env node
// Tiny local live view of a run (the big screen is the official one; this is for you).
//   node bin/monitor.js [repo folder | factory-logs folder]      ->  http://localhost:8787
// With no argument it follows the most recently updated factory-logs/ under work/ and samples/.
// Reads factory-logs/status.json and events.jsonl, which the factory rewrites on every report.
// Set MONITOR_PORT to use another port.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/config.js';

const arg = process.argv[2] ? path.resolve(process.argv[2]) : '';
const PORT = Number(process.env.MONITOR_PORT) || 8787;

const logsDirs = () => {
  if (arg) return [fs.existsSync(path.join(arg, 'status.json')) ? arg : path.join(arg, 'factory-logs')];
  const out = [];
  for (const base of ['work', 'samples']) {
    try {
      for (const d of fs.readdirSync(path.join(ROOT, base))) out.push(path.join(ROOT, base, d, 'factory-logs'));
    } catch {}
  }
  return out;
};
const latest = () => {
  let best = null;
  let bestT = -1;
  for (const d of logsDirs()) {
    try {
      const t = fs.statSync(path.join(d, 'status.json')).mtimeMs;
      if (t > bestT) [best, bestT] = [d, t];
    } catch {}
  }
  return best;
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
.done{color:#15803d}.blocked{color:#b91c1c}.in_progress,.working{color:#2563eb}.waiting_on_human{color:#b45309}code{font-size:12px}.k{display:inline-block;margin-right:20px}</style>
<h1>Software Factory <small id=run></small></h1><p id=now></p><div class=bar><i id=bar style="width:0"></i></div><p id=kpi></p>
<h3>Tasks</h3><table id=tasks></table><h3>Human interventions: <span id=hum>0</span></h3><h3>Recent events</h3><table id=ev></table>
<script>
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function tick(){const s=await (await fetch('/api')).json();if(!s.status){now.textContent='Waiting for a run to start (looking for factory-logs/status.json)...';return}const st=s.status;
run.textContent=st.runId+' - stage: '+st.stage;now.innerHTML='<b class='+esc(st.status)+'>'+esc(st.status)+'</b>: '+esc(st.now);bar.style.width=st.percentComplete+'%';
const tok=(st.usage.by_model||[]).reduce((a,m)=>a+m.input_tokens+m.output_tokens,0);
kpi.innerHTML=['<span class=k>progress: <b>'+st.progress.done+'/'+st.progress.total+' tasks</b></span>','<span class=k>tests: <b>'+st.tests.passed+' pass / '+st.tests.failed+' fail</b></span>','<span class=k>model calls: <b>'+st.usage.llm_calls+'</b></span>','<span class=k>tokens: <b>'+tok+'</b></span>','<span class=k>commits: <b>'+st.commits+'</b></span>','<span class=k>elapsed: <b>'+st.elapsedSeconds+'s</b></span>'].join('');
tasks.innerHTML=st.tasks.map(t=>'<tr><td>'+esc(t.id)+'</td><td>'+esc(t.title)+'</td><td class='+esc(t.status)+'>'+esc(t.status)+'</td></tr>').join('');
hum.textContent=st.human_interventions;
ev.innerHTML=s.events.reverse().map(e=>'<tr><td>'+esc(e.ts.slice(11,19))+'</td><td>'+esc(e.type)+'</td><td><code>'+esc(JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k])=>k!='ts'&&k!='type'))).slice(0,140))+'</code></td></tr>').join('')}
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
  .listen(PORT, '127.0.0.1', () => console.log(`monitor on http://localhost:${PORT} (watching ${arg || 'the newest factory-logs under work/ and samples/'})`));
