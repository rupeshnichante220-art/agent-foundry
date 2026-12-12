import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function trunc(s, n = 4000) {
  s = String(s ?? '');
  return s.length <= n ? s : s.slice(0, n / 2) + `\n...[truncated ${s.length - n} chars]...\n` + s.slice(-n / 2);
}

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

// Long test output buries the reason a test failed (a seed log, a progress list, then a clipped tail).
// Keep the lines that explain failures (FAIL/×/Error/expected/received/stack frames) with a little context, drop the noise.
export function failureDigest(out, max = 6000) {
  const lines = String(out || '').replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((l) => l.replace(/^\S+ test:\s?/, ''));
  const keep = new Set();
  lines.forEach((l, i) => {
    if (/\b(FAIL|AssertionError|TypeError|ReferenceError|SyntaxError|Error:|expected|Expected|Received|✗|×|❯ .*:\d+:\d+|Cannot find|is not a function|ECONN|ERR_)/.test(l)) {
      for (let k = Math.max(0, i - 1); k <= Math.min(lines.length - 1, i + 2); k++) keep.add(k);
    }
  });
  const picked = [...keep].sort((a, b) => a - b).map((i) => lines[i]).filter((l) => l.trim());
  const tail = lines.slice(-12).filter((l) => l.trim()).join('\n');
  let text = picked.length ? picked.join('\n') + '\n--- end of output ---\n' + tail : lines.join('\n');
  if (text.length > max) text = text.slice(0, max - 800) + '\n...[cut]...\n' + text.slice(-700);
  return text;
}

export function git(repo, ...args) {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  return { code: r.status ?? 1, stdout: r.stdout || '', out: (r.stdout || '') + (r.stderr || '') };
}

function killTree(pid) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
  else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

// Run a shell command with a hard timeout. Never throws.
export function run(cmd, cwd, timeoutMs = 300000, env = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = '';
    let timedOut = false;
    const child = spawn(cmd, { cwd, shell: true, windowsHide: true, env: { ...process.env, CI: '1', ...env } });
    const cap = (d) => {
      out += d.toString();
      if (out.length > 400000) out = out.slice(-200000);
    };
    child.stdout.on('data', cap);
    child.stderr.on('data', cap);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? 124 : code ?? 1, out: stripAnsi(out), timedOut, ms: Date.now() - t0 });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 127, out: String(e), timedOut: false, ms: Date.now() - t0 });
    });
  });
}

// Start a long-running process (a dev server). stop() kills the whole tree; output() is what it printed so far.
export function startBackground(cmd, cwd, env = {}) {
  let out = '';
  const child = spawn(cmd, { cwd, shell: true, windowsHide: true, detached: process.platform !== 'win32', env: { ...process.env, BROWSER: 'none', ...env } });
  const cap = (d) => {
    out += d.toString();
    if (out.length > 200000) out = out.slice(-100000);
  };
  child.stdout.on('data', cap);
  child.stderr.on('data', cap);
  child.on('error', (e) => (out += String(e)));
  let exited = false;
  child.on('close', () => (exited = true));
  return {
    output: () => stripAnsi(out),
    exited: () => exited,
    stop: () => {
      try {
        if (process.platform === 'win32') killTree(child.pid);
        else process.kill(-child.pid, 'SIGKILL');
      } catch {}
    },
  };
}

// Pull pass/fail counts out of common test runners' output. Sums across several
// runs in one output (e.g. frontend + backend test commands chained together).
export function parseTests(out, code = 0) {
  const s = stripAnsi(out || '');
  const sum = (re, i = 1) => [...s.matchAll(re)].reduce((a, m) => a + Number(m[i] || 0), 0);
  let passed = null;
  let failed = null;
  if (/^(?:#|ℹ)\s*pass\s+\d+/m.test(s)) {
    passed = sum(/^(?:#|ℹ)\s*pass\s+(\d+)/gm);
    failed = sum(/^(?:#|ℹ)\s*fail\s+(\d+)/gm);
  } else if (/(?:Passed|Failed)!\s+-\s+Failed:/.test(s)) {
    failed = sum(/(?:Passed|Failed)!\s+-\s+Failed:\s+(\d+),\s+Passed:\s+(\d+)/g, 1);
    passed = sum(/(?:Passed|Failed)!\s+-\s+Failed:\s+(\d+),\s+Passed:\s+(\d+)/g, 2);
  } else if (/^\s*Tests\s+.*\(\d+\)/m.test(s)) {
    // Vitest: "Tests  1 failed | 2 passed (3)"
    passed = 0;
    failed = 0;
    for (const m of s.matchAll(/^\s*Tests\s+(.*)\(\d+\)/gm)) {
      passed += Number(m[1].match(/(\d+) passed/)?.[1] ?? 0);
      failed += Number(m[1].match(/(\d+) failed/)?.[1] ?? 0);
    }
  } else if (/Tests:\s+.*\d+ total/.test(s)) {
    // Jest: "Tests:  1 failed, 1 skipped, 7 passed, 9 total"
    passed = 0;
    failed = 0;
    for (const m of s.matchAll(/Tests:\s+(.*?\d+ total)/g)) {
      passed += Number(m[1].match(/(\d+) passed/)?.[1] ?? 0);
      failed += Number(m[1].match(/(\d+) failed/)?.[1] ?? 0);
    }
  } else if (/\d+ (passed|failed)/.test(s)) {
    passed = sum(/(\d+) passed/g);
    failed = sum(/(\d+) failed/g);
  } else if (/^--- (PASS|FAIL)/m.test(s)) {
    passed = (s.match(/^--- PASS/gm) || []).length;
    failed = (s.match(/^--- FAIL/gm) || []).length;
  }
  if (passed === null) return { passed: code === 0 ? 1 : 0, failed: code === 0 ? 0 : 1, total: 1, parsed: false };
  return { passed, failed, total: passed + failed, parsed: true };
}

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'obj', 'dist', 'build', '.venv', 'venv', '__pycache__', 'target', '.next', 'coverage']);
const BINARY_EXT = /\.(png|jpe?g|gif|ico|pdf|zip|gz|dll|exe|so|dylib|woff2?|ttf|mp[34]|class|jar|lock)$/i;

export function walk(repo, { maxDepth = 6, max = 600 } = {}) {
  const out = [];
  const go = (dir, depth) => {
    if (depth > maxDepth || out.length >= max) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(e.name)) continue;
        go(path.join(dir, e.name), depth + 1);
      } else if (!BINARY_EXT.test(e.name)) {
        out.push(path.relative(repo, path.join(dir, e.name)).replace(/\\/g, '/'));
        if (out.length >= max) return;
      }
    }
  };
  go(repo, 0);
  return out;
}

export function listFiles(repo) {
  if (fs.existsSync(path.join(repo, '.git'))) {
    const r = git(repo, 'ls-files');
    if (r.code === 0) return r.stdout.split('\n').filter((f) => f && !BINARY_EXT.test(f)).slice(0, 800);
  }
  return walk(repo);
}

const FRAMEWORK_HINTS = ['react', 'react-dom', 'next', 'vite', 'vitest', 'jest', '@testing-library/react', 'express', 'fastify', 'koa', '@nestjs/core', 'typescript', 'mocha', 'playwright', '@playwright/test', 'cypress', 'react-scripts', 'recharts', 'drizzle-orm', 'zod', 'pg'];

function readPkg(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
const realTest = (pkg) => pkg?.scripts?.test && !/no test specified/.test(pkg.scripts.test);
const depNames = (pkg) => Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies });
const firstScript = (pkg, names) => names.find((n) => pkg?.scripts?.[n]);

// Node/TypeScript/React repos: one package, a pnpm/npm workspace, or a split repo (client/ + server/).
// Also finds the type-check, build and browser-test commands, and what the database needs.
function detectNode(repo) {
  const has = (f) => fs.existsSync(path.join(repo, f));
  const root = readPkg(path.join(repo, 'package.json'));
  const pm = has('pnpm-lock.yaml') || has('pnpm-workspace.yaml') || /^pnpm/.test(root?.packageManager || '') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
  const sub = walk(repo, { maxDepth: 3, max: 3000 })
    .filter((f) => /(^|\/)package\.json$/.test(f) && f !== 'package.json')
    .map((f) => path.dirname(f).replace(/\\/g, '/'));
  const pkgs = [{ dir: '.', pkg: root }, ...sub.map((dir) => ({ dir, pkg: readPkg(path.join(repo, dir, 'package.json')) }))];
  const names = pkgs.flatMap((p) => depNames(p.pkg));
  const frameworks = [...new Set(names.filter((d) => FRAMEWORK_HINTS.includes(d)))];
  if (names.some((d) => /(^|\/)sunset-ui$/.test(d))) frameworks.push('sunset-ui');
  const anyScript = (n) => pkgs.some((p) => p.pkg?.scripts?.[n]);
  const composeFile = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'].find(has);
  const checks = { typecheck: '', build: '', e2e: '' };
  const envCmds = composeFile ? ['docker compose up -d --wait'] : [];
  const dbCmds = [];
  let testCmd = '';
  let setupCmd = '';

  if (pm === 'pnpm') {
    setupCmd = has('node_modules') ? '' : `pnpm install${has('pnpm-lock.yaml') ? ' --frozen-lockfile' : ''}`;
    testCmd = realTest(root) ? 'pnpm test' : 'pnpm -r --if-present test';
    const tcRoot = firstScript(root, ['typecheck', 'type-check', 'check-types']);
    const tcAny = ['typecheck', 'type-check', 'check-types'].find(anyScript);
    checks.typecheck = tcRoot ? `pnpm run ${tcRoot}` : tcAny ? `pnpm -r --if-present run ${tcAny}` : '';
    checks.build = root?.scripts?.build ? 'pnpm run build' : anyScript('build') ? 'pnpm -r --if-present run build' : '';
    const e2eRoot = firstScript(root, ['e2e', 'test:e2e', 'e2e:test']);
    if (e2eRoot) checks.e2e = `pnpm run ${e2eRoot}`;
    else if (frameworks.includes('@playwright/test') || frameworks.includes('playwright')) checks.e2e = 'pnpm exec playwright test';
    const dbName = (n) => (root?.scripts?.[n] ? `pnpm run ${n}` : anyScript(n) ? `pnpm -r --if-present run ${n}` : '');
    if (dbName('db:reset')) dbCmds.push(dbName('db:reset'));
    else for (const n of ['db:migrate', 'db:push', 'db:seed']) if (dbName(n)) dbCmds.push(dbName(n));
  } else if (pm === 'yarn') {
    setupCmd = has('node_modules') ? '' : 'yarn install';
    testCmd = realTest(root) ? 'yarn test' : 'node --test';
    const tc = firstScript(root, ['typecheck', 'type-check']);
    if (tc) checks.typecheck = `yarn ${tc}`;
    if (root?.scripts?.build) checks.build = 'yarn build';
  } else {
    const installer = (dir) => (fs.existsSync(path.join(repo, dir, 'package-lock.json')) ? 'ci' : 'install');
    const prefix = (dir) => (dir === '.' ? 'npm' : `npm --prefix "${dir}"`);
    const setup = [];
    const tests = [];
    if (realTest(root)) {
      tests.push('npm test');
      if (depNames(root).length && !has('node_modules')) setup.push(`npm ${installer('.')}`);
      for (const p of pkgs.slice(1)) if (realTest(p.pkg) && !fs.existsSync(path.join(repo, p.dir, 'node_modules')) && depNames(p.pkg).length && !root.workspaces) setup.push(`${prefix(p.dir)} ${installer(p.dir)}`);
    } else {
      for (const p of pkgs) {
        if (!realTest(p.pkg)) continue;
        tests.push(`${prefix(p.dir)} test`);
        if (depNames(p.pkg).length && !fs.existsSync(path.join(repo, p.dir, 'node_modules'))) setup.push(`${prefix(p.dir)} ${installer(p.dir)}`);
      }
      if (!tests.length) tests.push('node --test');
    }
    testCmd = tests.join(' && ');
    setupCmd = setup.join(' && ');
    const tc = firstScript(root, ['typecheck', 'type-check']);
    if (tc) checks.typecheck = `npm run ${tc}`;
    if (root?.scripts?.build) checks.build = 'npm run build';
  }
  // how to start the app for a browser check: a root "dev" script, or every package's "dev" in parallel
  const web = { startCmd: root?.scripts?.dev ? (pm === 'npm' ? 'npm run dev' : `${pm} run dev`) : pm === 'pnpm' && anyScript('dev') ? 'pnpm -r --parallel --if-present run dev' : '' };
  return { stack: 'node', pm, testCmd, setupCmd, frameworks, checks, envCmds, dbCmds, web };
}

export function detectStack(repo) {
  const has = (f) => fs.existsSync(path.join(repo, f));
  const files = walk(repo, { maxDepth: 3, max: 400 });
  const any = (re) => files.some((f) => re.test(f));
  if (has('package.json') || any(/(^|\/)package\.json$/)) {
    if (!has('package.json') && (any(/\.(sln|csproj)$/) || has('pom.xml'))) {
      // non-node root with a nested frontend: fall through to the root language
    } else return detectNode(repo);
  }
  if (any(/\.(sln|csproj)$/)) return { stack: 'dotnet', testCmd: 'dotnet test', setupCmd: '', frameworks: [], checks: {}, envCmds: [], dbCmds: [] };
  if (has('pyproject.toml') || has('requirements.txt') || has('setup.py') || has('pytest.ini') || any(/(^|\/)test_.*\.py$/))
    return { stack: 'python', testCmd: 'python -m pytest -q', setupCmd: has('requirements.txt') ? 'python -m pip install -r requirements.txt' : '', frameworks: [], checks: {}, envCmds: [], dbCmds: [] };
  if (has('pom.xml')) return { stack: 'java-maven', testCmd: 'mvn -q test', setupCmd: '', frameworks: [], checks: {}, envCmds: [], dbCmds: [] };
  if (has('build.gradle') || has('build.gradle.kts')) return { stack: 'java-gradle', testCmd: 'gradle test', setupCmd: '', frameworks: [], checks: {}, envCmds: [], dbCmds: [] };
  if (has('go.mod')) return { stack: 'go', testCmd: 'go test ./... -v', setupCmd: '', frameworks: [], checks: {}, envCmds: [], dbCmds: [] };
  if (has('Cargo.toml')) return { stack: 'rust', testCmd: 'cargo test', setupCmd: '', frameworks: [], checks: {}, envCmds: [], dbCmds: [] };
  return { stack: 'unknown', testCmd: '', setupCmd: '', frameworks: [], checks: {}, envCmds: [], dbCmds: [] };
}

// File access confined to the repo, with an undo log so a blocked task can be rolled back.
export class Workspace {
  constructor(repo) {
    this.repo = path.resolve(repo);
    this.undo = new Map();
  }
  safe(rel) {
    if (!rel || typeof rel !== 'string') throw new Error('empty path');
    const abs = path.resolve(this.repo, rel);
    const r = path.relative(this.repo, abs);
    if (!r || r.startsWith('..') || path.isAbsolute(r) || r.split(path.sep)[0] === '.git') throw new Error(`unsafe path: ${rel}`);
    return abs;
  }
  read(rel) {
    const abs = this.safe(rel);
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
  }
  write(rel, content) {
    const abs = this.safe(rel);
    const key = path.relative(this.repo, abs).replace(/\\/g, '/');
    if (!this.undo.has(key)) this.undo.set(key, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return key;
  }
  paths() {
    return [...this.undo.keys()];
  }
  revert() {
    for (const [rel, orig] of this.undo) {
      const abs = path.join(this.repo, rel);
      if (orig === null) fs.rmSync(abs, { force: true });
      else fs.writeFileSync(abs, orig);
    }
    this.undo.clear();
  }
  commit() {
    this.undo.clear();
  }
}
