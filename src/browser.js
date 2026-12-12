import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// Minimal browser driver with ZERO downloads: it starts the Chrome or Edge that is already installed,
// headless, and talks to it over the DevTools protocol (Node 22 has a built-in WebSocket).
// Good enough to open a page, click, type, wait for text, read console errors and take a screenshot.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findBrowser() {
  const env = process.env.FACTORY_BROWSER;
  if (env && fs.existsSync(env)) return env;
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const list = [
    path.join(pf, 'Google/Chrome/Application/chrome.exe'),
    path.join(pf86, 'Google/Chrome/Application/chrome.exe'),
    path.join(local, 'Google/Chrome/Application/chrome.exe'),
    path.join(pf86, 'Microsoft/Edge/Application/msedge.exe'),
    path.join(pf, 'Microsoft/Edge/Application/msedge.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ];
  return list.find((p) => p && fs.existsSync(p)) || null;
}

export class Browser {
  constructor({ exe = findBrowser(), width = 1280, height = 800 } = {}) {
    if (!exe) throw new Error('no Chrome or Edge found; set FACTORY_BROWSER to the browser executable');
    this.exe = exe;
    this.width = width;
    this.height = height;
    this.id = 0;
    this.waiting = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
    this.loaded = null;
  }

  async launch() {
    this.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-browser-'));
    this.proc = spawn(
      this.exe,
      ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${this.profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', `--window-size=${this.width},${this.height}`, 'about:blank'],
      { stdio: 'ignore' },
    );
    this.proc.on('error', () => {});
    const portFile = path.join(this.profile, 'DevToolsActivePort');
    let port = 0;
    for (let i = 0; i < 100 && !port; i++) {
      if (fs.existsSync(portFile)) port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]) || 0;
      else await sleep(150);
    }
    if (!port) throw new Error('the browser did not start in time');
    let wsUrl = '';
    for (let i = 0; i < 40 && !wsUrl; i++) {
      try {
        const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        wsUrl = pages.find((p) => p.type === 'page')?.webSocketDebuggerUrl || '';
      } catch {}
      if (!wsUrl) await sleep(150);
    }
    if (!wsUrl) throw new Error('could not find a browser page to control');
    this.ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = () => rej(new Error('could not connect to the browser'));
    });
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.waiting.has(m.id)) {
        const { res, rej } = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result);
      } else if (m.method === 'Page.loadEventFired') this.loaded?.();
      else if (m.method === 'Runtime.exceptionThrown') {
        const msg = m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception';
        this.exceptions.push(msg);
        this.consoleErrors.push(msg);
      }
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') this.consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    };
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    return this;
  }

  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.id;
      this.waiting.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.waiting.delete(id)) rej(new Error(`browser did not answer ${method}`));
      }, 30000);
    });
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }

  async goto(url, timeoutMs = 20000) {
    const loaded = new Promise((r) => (this.loaded = r));
    await this.send('Page.navigate', { url });
    await Promise.race([loaded, sleep(timeoutMs)]);
    await sleep(300);
  }

  // selector is CSS, or  text=Some words  to pick the smallest clickable element containing that text
  async click(selector, timeoutMs = 8000) {
    const find = selector.startsWith('text=')
      ? `(() => { const t = ${JSON.stringify(selector.slice(5))}.toLowerCase(); const c = [...document.querySelectorAll('button,a,[role=button],[role=tab],[role=menuitem],input[type=submit],label,li,td,span,div')].filter((e) => (e.innerText || e.value || '').trim().toLowerCase().includes(t)); c.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length); return c[0] || null; })()`
      : `document.querySelector(${JSON.stringify(selector)})`;
    await this.waitFor(`!!${find}`, timeoutMs, `element ${selector}`);
    await this.eval(`(() => { const el = ${find}; el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
    await sleep(300);
  }

  // works with React-controlled inputs (sets the value through the native setter and fires input/change)
  async type(selector, text) {
    await this.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 8000, `input ${selector}`);
    await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);
  }

  async waitFor(expression, timeoutMs, what) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try {
        if (await this.eval(expression)) return true;
      } catch {}
      await sleep(200);
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  expectText(text, timeoutMs = 8000) {
    return this.waitFor(`document.body && document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`, timeoutMs, `text "${text}"`);
  }

  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }

  // What a model needs to plan clicks: the visible text and the controls with ways to select them.
  async snapshot() {
    return this.eval(`(() => {
      const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
      const sel = (e) => e.id ? '#' + CSS.escape(e.id) : e.getAttribute('name') ? e.tagName.toLowerCase() + '[name=' + JSON.stringify(e.getAttribute('name')) + ']' : e.getAttribute('data-testid') ? '[data-testid=' + JSON.stringify(e.getAttribute('data-testid')) + ']' : e.getAttribute('placeholder') ? e.tagName.toLowerCase() + '[placeholder=' + JSON.stringify(e.getAttribute('placeholder')) + ']' : e.getAttribute('aria-label') ? e.tagName.toLowerCase() + '[aria-label=' + JSON.stringify(e.getAttribute('aria-label')) + ']' : null;
      const controls = [...document.querySelectorAll('a[href],button,input,select,textarea,[role=button],[role=tab],[role=menuitem],[role=link]')].filter(vis).slice(0, 60).map((e) => {
        const text = (e.innerText || e.value || '').trim().slice(0, 50);
        return { tag: e.tagName.toLowerCase(), type: e.getAttribute('type') || undefined, text, selector: sel(e) || (text ? 'text=' + text : null), href: e.getAttribute('href') || undefined, placeholder: e.getAttribute('placeholder') || undefined };
      }).filter((c) => c.selector);
      return { url: location.href, title: document.title, text: (document.body ? document.body.innerText : '').slice(0, 2500), controls };
    })()`);
  }

  async close() {
    try {
      this.ws?.close();
    } catch {}
    try {
      this.proc?.kill();
    } catch {}
    await sleep(400);
    try {
      fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 3 });
    } catch {}
  }
}
