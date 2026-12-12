import fs from 'node:fs';
import path from 'node:path';
import { Browser, findBrowser } from './browser.js';
import { startBackground, trunc } from './tools.js';
import { FatalError } from './llm.js';

// Browser check of the running app, with the Chrome or Edge that is already installed (no download).
// 1. start the app (root "dev" script, or FACTORY_WEB_START), wait until a URL answers with HTML
// 2. open it: the page must render and raise no script errors; a screenshot is kept
// 3. a Browser Tester model looks at the page (visible text + controls) and plans a few click/type/expect
//    steps for the NEW feature; the factory runs them, takes a screenshot per round, and reports failures
// Returns { ran, ok, problems[], steps[], shots[], skipped? }. Never throws except a budget FatalError.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STEP_KINDS = ['goto', 'click', 'type', 'expect', 'wait'];

const SYSTEM = `You are the Browser Tester of an autonomous software factory. You look at a RUNNING web app and decide what to click, type and check, as a real user would, to verify that the NEW FEATURE works.
Reply with ONLY JSON: {"steps":[{"do":"click|type|expect|goto|wait","target":"selector","value":"text","path":"/route"}],"done":true,"reason":"one line"}
Rules:
- Use ONLY controls listed in PAGE.controls; copy their "selector" exactly as "target". Never invent controls.
- click: {"do":"click","target":sel}. type: {"do":"type","target":sel,"value":"text to type"}. expect: {"do":"expect","value":"text that must be visible on the page"}. goto: {"do":"goto","path":"/route"} (same app only). wait: {"do":"wait"}.
- At most 6 steps per reply. End the check with an "expect" that proves the feature worked (use values you typed or text the feature must show).
- "done":true when your steps finish the check. "done":false if you need to see the page again after these steps before choosing what comes next.
- If the feature is not on the current page, click links to reach it. Use realistic test data.`;

export function validateSteps(o) {
  if (!o || !Array.isArray(o.steps)) return 'must be {"steps":[...],"done":true|false}';
  for (const s of o.steps) {
    if (!STEP_KINDS.includes(s?.do)) return `each step needs "do" as one of ${STEP_KINDS.join('|')}`;
    if ((s.do === 'click' || s.do === 'type') && (typeof s.target !== 'string' || !s.target)) return `${s.do} needs a string "target" (a selector from PAGE.controls)`;
    if ((s.do === 'type' || s.do === 'expect') && typeof s.value !== 'string') return `${s.do} needs a string "value"`;
    if (s.do === 'goto' && !(typeof s.path === 'string' && s.path.startsWith('/'))) return 'goto needs "path" starting with /';
  }
  return null;
}

const describe = (s) => `${s.do}${s.target ? ' ' + s.target : ''}${s.value ? ' ' + JSON.stringify(s.value) : ''}${s.path ? ' ' + s.path : ''}`;

async function runStep(b, s, origin) {
  if (s.do === 'goto') {
    const u = new URL(s.path, origin);
    if (u.origin !== origin) throw new Error('goto must stay on the app origin');
    return b.goto(u.href);
  }
  if (s.do === 'click') return b.click(s.target, 6000);
  if (s.do === 'type') return b.type(s.target, s.value);
  if (s.do === 'expect') return b.expectText(s.value, 8000);
  return sleep(1500);
}

async function isHtml(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2500), headers: { accept: 'text/html' } });
    return r.ok && /text\/html/i.test(r.headers.get('content-type') || '');
  } catch {
    return false;
  }
}

async function waitForApp(server, timeoutMs, preferred) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const seen = [...(server.output().matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d+/g))].map((m) => m[0].replace('0.0.0.0', 'localhost'));
    const candidates = [...new Set([preferred, ...seen, 'http://localhost:5173', 'http://localhost:4173', 'http://localhost:3000', 'http://localhost:8080'].filter(Boolean))];
    for (const c of candidates) if (await isHtml(c)) return c;
    if (server.exited()) return null;
    await sleep(1500);
  }
  return null;
}

export async function webCheck({ repo, codebase, config, llm, log, request, doneTasks = [], outDir, rounds }) {
  const cfg = config.web || {};
  const skip = (reason) => ({ ran: false, ok: true, problems: [], steps: [], shots: [], skipped: reason });
  if (cfg.enabled === false) return skip('disabled in config');
  const startCmd = process.env.FACTORY_WEB_START || codebase.web?.startCmd;
  if (!startCmd) return skip('no "dev" script to start the app');
  if (!findBrowser()) return skip('no Chrome or Edge found');
  fs.mkdirSync(outDir, { recursive: true });
  const maxRounds = rounds ?? cfg.rounds ?? 3;
  const problems = [];
  const history = [];
  const shots = [];
  const server = startBackground(startCmd, repo);
  const b = new Browser();
  try {
    const url = await waitForApp(server, cfg.startTimeoutMs ?? 120000, process.env.FACTORY_WEB_URL);
    if (!url) {
      problems.push(`The app did not start or serve a page within ${Math.round((cfg.startTimeoutMs ?? 120000) / 1000)}s using "${startCmd}". Output tail:\n${trunc(server.output(), 1500)}`);
      // most likely an environment problem (no .env, port taken, DB down): reported, but not something a code fix can cure
      return { ran: true, ok: false, startFailed: true, problems, steps: history, shots };
    }
    const origin = new URL(url).origin;
    await b.launch();
    await b.goto(url);
    await sleep(500);
    const shot = async (name) => {
      try {
        shots.push(await b.screenshot(path.join(outDir, name)));
      } catch {}
    };
    await shot('home.png');
    let snap = await b.snapshot();
    if (b.exceptions.length) problems.push(`The page raised script errors on load: ${trunc(b.exceptions.join(' | '), 500)}`);
    if (!snap.text.trim() && !snap.controls.length) problems.push('The page is blank after load (no text and no controls).');
    for (let round = 1; round <= maxRounds && !problems.length; round++) {
      let plan;
      try {
        plan = await llm.json({
          role: 'browser',
          system: SYSTEM,
          user: [
            `REQUEST: ${request}`,
            doneTasks.length ? `FEATURE PARTS BUILT:\n${doneTasks.map((t) => `- ${t.title}`).join('\n')}` : '',
            `PAGE: ${JSON.stringify({ url: snap.url, title: snap.title, text: snap.text, controls: snap.controls })}`,
            history.length ? `STEPS ALREADY RUN (all passed): ${history.map(describe).join(' ; ')}` : '',
            `Round ${round} of ${maxRounds}.`,
          ].filter(Boolean).join('\n\n'),
          validate: validateSteps,
          tries: 2,
        });
      } catch (e) {
        if (e instanceof FatalError) throw e;
        log.event('browser_planner_failed', { error: e.message });
        break; // a planner that cannot produce steps must not fail the app
      }
      if (!plan.steps.length) break;
      const before = b.exceptions.length;
      let failed = false;
      for (const s of plan.steps.slice(0, 6)) {
        try {
          await runStep(b, s, origin);
          history.push(s);
        } catch (e) {
          problems.push(`Browser step failed: ${describe(s)} -> ${e.message}. Page text at that moment: ${trunc((await b.eval('document.body ? document.body.innerText : ""').catch(() => '')), 400)}`);
          failed = true;
          break;
        }
      }
      await shot(`step-${round}.png`);
      if (b.exceptions.length > before) problems.push(`The page raised script errors while using it: ${trunc(b.exceptions.slice(before).join(' | '), 500)}`);
      if (failed || plan.done) break;
      snap = await b.snapshot();
    }
    return { ran: true, ok: problems.length === 0, problems, steps: history, shots, url };
  } finally {
    await b.close().catch(() => {});
    server.stop();
  }
}
