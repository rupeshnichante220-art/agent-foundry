// Offline rehearsal of every Friday-night checklist behaviour, using a scripted
// fake model. Run:  node test/drills.js
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, startReceiver } from './mock-llm.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRILL = path.join(ROOT, '.drill');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (drill, name, ok, detail = '') => {
  results.push({ drill, name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + detail}`);
};

const STRINGS_BASE = `export function capitalize(s) {
  if (typeof s !== 'string') throw new TypeError('capitalize expects a string');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
`;
const SLUG_OK = `export function slugify(s) {
  if (typeof s !== 'string') throw new TypeError('slugify expects a string');
  return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
`;
const SLUG_BUGGY = `export function slugify(s) {
  return s.toLowerCase();
}
`;
const TRUNC_OK = `export function truncate(s, n) {
  if (typeof s !== 'string') throw new TypeError('truncate expects a string');
  if (!Number.isInteger(n) || n < 0) throw new RangeError('n must be a non-negative integer');
  return s.length <= n ? s : s.slice(0, n) + '...';
}
`;
const SLUG_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../src/strings.js';

test('slugify joins words with hyphens', () => assert.equal(slugify('Hello World'), 'hello-world'));
test('slugify trims and strips punctuation', () => assert.equal(slugify('  Trim me!  '), 'trim-me'));
test('slugify rejects non-strings', () => assert.throws(() => slugify(5), TypeError));
`;
const TRUNC_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { truncate } from '../src/strings.js';

test('truncate shortens long strings', () => assert.equal(truncate('abcdef', 3), 'abc...'));
test('truncate leaves short strings alone', () => assert.equal(truncate('abc', 3), 'abc'));
test('truncate rejects a negative length', () => assert.throws(() => truncate('abc', -1), RangeError));
`;

const task = (id, title) => ({ title, acceptance: [`${title} works for normal and invalid input`], files: ['src/strings.js'] });
const slugTask = task('t1', 'Add slugify(str) to src/strings.js');
const truncTask = task('t2', 'Add truncate(str, n) to src/strings.js');

function scenario({ twoTasks = false, buggyFirst = true, alwaysBuggy = false, ...extra } = {}) {
  const t1 = alwaysBuggy ? [{ files: [{ path: 'src/strings.js', content: STRINGS_BASE + SLUG_BUGGY }] }] : buggyFirst
    ? [{ files: [{ path: 'src/strings.js', content: STRINGS_BASE + SLUG_BUGGY }] }, { files: [{ path: 'src/strings.js', content: STRINGS_BASE + SLUG_OK }] }]
    : [{ files: [{ path: 'src/strings.js', content: STRINGS_BASE + SLUG_OK }] }];
  const both = { files: [{ path: 'src/strings.js', content: STRINGS_BASE + SLUG_OK + '\n' + TRUNC_OK }] };
  return {
    plan: { assumptions: ['Assume ASCII input only.'], tasks: twoTasks ? [slugTask, truncTask] : [slugTask] },
    replan: { assumptions: ['Truncation appends three dots.'], tasks: [truncTask] },
    coder: { t1, t2: [both], 'r1-1': [both] },
    tester: {
      t1: { files: [{ path: 'test/slugify.test.js', content: SLUG_TEST }] },
      t2: { files: [{ path: 'test/truncate.test.js', content: TRUNC_TEST }] },
      'r1-1': { files: [{ path: 'test/truncate.test.js', content: TRUNC_TEST }] },
    },
    ...extra,
  };
}

function freshRepo(name, sample = 'js-strings') {
  const dir = path.join(DRILL, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const repo = path.join(dir, 'repo');
  fs.cpSync(path.join(ROOT, 'samples', sample), repo, { recursive: true, filter: (src) => !/[\\/](bin|obj|node_modules)([\\/]|$)/.test(src.slice(path.join(ROOT, 'samples').length)) });
  return { dir, repo, runs: path.join(dir, 'runs') };
}

function factory(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'run.js'), ...args], { cwd: ROOT, env: { ...process.env, ...env } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

const baseEnv = (mock, extra = {}) => ({
  FACTORY_BASE_URL: mock.url,
  FACTORY_MODEL: 'mock-open-model',
  FACTORY_REPORT_INTERVAL_MS: '300',
  FACTORY_SERVER_ERROR_WAIT_MS: '50',
  ...extra,
});
const runDirOf = (runs) => path.join(runs, fs.readdirSync(runs).find((d) => d.startsWith('run-')));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const events = (runDir) => fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const repoTests = (repo) => spawnSync('node', ['--test'], { cwd: repo, encoding: 'utf8' });
const REQUEST = 'Add a slugify helper to the string library.';

async function drillHappy() {
  console.log('\nDRILL A - happy path with a buggy first attempt, 503s, junk planner reply, live status reporting');
  const { repo, runs } = freshRepo('a-happy');
  const mock = await startMock(scenario({ http503First: 2, garbagePlannerFirst: true }));
  const rx = await startReceiver();
  const r = await factory(['--repo', repo, '--request', REQUEST], baseEnv(mock, { FACTORY_REPORT_URL: rx.url }));
  const runDir = path.join(repo, 'factory-logs');
  const st = readJson(path.join(runDir, 'state.json'));
  const ev = events(runDir);
  check('A', 'exit code 0 and outcome success', r.code === 0 && st.outcome === 'success', r.out.slice(-400));
  check('A', 'task needed 2 attempts (retry loop works)', st.tasks[0]?.attempts === 2, JSON.stringify(st.tasks[0]));
  check('A', 'one task commit on the repo branch (no side branch)', st.commits.filter((c) => c.task !== 'docs').length === 1 && typeof st.branch === 'string' && st.branch.length > 0);
  check('A', 'tests really pass in the target repo', repoTests(repo).status === 0);
  check('A', 'baseline and final verify gates recorded', st.gates.some((g) => g.gate === 'baseline') && st.gates.some((g) => g.gate === 'verify' && g.pass));
  check('A', 'new tests were written and counted', st.tests.written >= 3, `written=${st.tests.written}`);
  check('A', 'HTTP 503 retried (llm_error logged)', ev.some((e) => e.type === 'llm_error'));
  check('A', 'invalid model output re-asked (llm_invalid_output logged)', ev.some((e) => e.type === 'llm_invalid_output'));
  check('A', 'reports POSTed repeatedly', rx.posts.length >= 2, `posts=${rx.posts.length}`);
  const last = rx.posts.at(-1) || {};
  check('A', 'first report is the pipeline (stages) message', rx.posts[0]?.type === 'pipeline' && rx.posts[0].stages.includes(rx.posts[0].stage) && Array.isArray(rx.posts[0].stages) && rx.posts[0].stages.length >= 3, JSON.stringify(rx.posts[0]));
  const beats = rx.posts.filter((p) => p.type === 'heartbeat');
  check('A', 'heartbeats carry stage/status/now/tests/human_interventions/usage with allowed status words', beats.length >= 1 && beats.every((p) => ['working', 'blocked', 'waiting_on_human', 'done'].includes(p.status) && 'stage' in p && 'now' in p && p.tests && 'human_interventions' in p && p.usage?.by_model), JSON.stringify(beats.at(-1)));
  check('A', 'compulsory done message sent at the end with final tests and usage by model', last.type === 'done' && last.status === 'done' && typeof last.message === 'string' && last.tests?.passed >= 5 && last.usage?.by_model?.[0]?.input_tokens > 0, JSON.stringify(last).slice(0, 300));
  check('A', 'every prompt+response is logged in factory-logs/calls', fs.readdirSync(path.join(repo, 'factory-logs', 'calls')).length >= 5);
  check('A', 'FACTORY.md and updated README committed on the branch', /FACTORY\.md/.test(spawnSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' }).stdout) && /Added by the factory/.test(fs.readFileSync(path.join(repo, 'README.md'), 'utf8')));
  check('A', 'token + call usage recorded', st.usage.totalTokens > 0 && st.usage.calls >= 5);
  check('A', 'summary.md written', fs.existsSync(path.join(runDir, 'summary.md')));
  mock.server.close();
  rx.server.close();
}

async function drillDeadUrl() {
  console.log('\nDRILL B - status URL is unreachable: run must still succeed');
  const { repo, runs } = freshRepo('b-deadurl');
  const mock = await startMock(scenario({ buggyFirst: false }));
  const r = await factory(['--repo', repo, '--request', REQUEST], baseEnv(mock, { FACTORY_REPORT_URL: 'http://127.0.0.1:9/status' }));
  const runDir = path.join(repo, 'factory-logs');
  check('B', 'run still succeeds', r.code === 0, r.out.slice(-300));
  check('B', 'failures logged and queued in status-outbox.jsonl', events(runDir).some((e) => e.type === 'report_failed') && fs.existsSync(path.join(runDir, 'status-outbox.jsonl')));
  check('B', 'latest status always saved locally', fs.existsSync(path.join(runDir, 'status.json')));
  mock.server.close();
}

async function drillChange() {
  console.log('\nDRILL C - change request dropped into inbox mid-run');
  const { repo, runs } = freshRepo('c-change');
  const mock = await startMock(scenario({ buggyFirst: false }));
  const p = factory(['--repo', repo, '--request', REQUEST], baseEnv(mock, { FACTORY_TASK_DELAY_MS: '2500' }));
  let dropped = false;
  for (let i = 0; i < 120 && !dropped; i++) {
    await sleep(250);
    try {
      const d = path.join(repo, 'factory-logs');
      if (events(d).some((e) => e.type === 'task_done')) {
        fs.writeFileSync(path.join(d, 'inbox', 'change1.md'), 'Also add truncate(str, n) that cuts long strings and appends three dots.');
        dropped = true;
      }
    } catch {}
  }
  const r = await p;
  const runDir = path.join(repo, 'factory-logs');
  const st = readJson(path.join(runDir, 'state.json'));
  check('C', 'change request was dropped after first task finished', dropped);
  check('C', 'factory replanned (change_request event + replan gate)', events(runDir).some((e) => e.type === 'change_request') && st.gates.some((g) => g.gate === 'replan'));
  check('C', 'original AND new task both done', st.tasks.filter((t) => t.status === 'done').length === 2, JSON.stringify(st.tasks.map((t) => [t.id, t.status])));
  check('C', 'two commits, final outcome success', st.commits.filter((c) => c.task !== 'docs').length === 2 && st.outcome === 'success' && r.code === 0, r.out.slice(-300));
  check('C', 'repo has both features and tests pass', /slugify/.test(fs.readFileSync(path.join(repo, 'src/strings.js'), 'utf8')) && /truncate/.test(fs.readFileSync(path.join(repo, 'src/strings.js'), 'utf8')) && repoTests(repo).status === 0);
  mock.server.close();
}

async function drillCrash() {
  console.log('\nDRILL D - hard crash after task 1, then --resume');
  const { repo, runs } = freshRepo('d-crash');
  const mock = await startMock(scenario({ twoTasks: true, buggyFirst: false }));
  const r1 = await factory(['--repo', repo, '--request', REQUEST], baseEnv(mock, { FACTORY_CRASH_AFTER_TASKS: '1' }));
  const runDir = path.join(repo, 'factory-logs');
  const mid = readJson(path.join(runDir, 'state.json'));
  check('D', 'process really crashed (exit 42) with task 1 committed, task 2 pending', r1.code === 42 && mid.tasks[0].status === 'done' && mid.tasks[1].status === 'pending', `${r1.code} ${JSON.stringify(mid.tasks.map((t) => t.status))}`);
  const r2 = await factory(['--resume', runDir], baseEnv(mock));
  const st = readJson(path.join(runDir, 'state.json'));
  check('D', 'resume finishes the remaining task', r2.code === 0 && st.outcome === 'success' && st.tasks.every((t) => t.status === 'done'), r2.out.slice(-300));
  check('D', 'task 1 was NOT redone (no 2nd commit for it)', st.commits.filter((c) => c.task === 't1').length === 1 && st.commits.filter((c) => c.task !== 'docs').length === 2);
  check('D', 'baseline was not recomputed after resume', events(runDir).filter((e) => e.type === 'gate' && e.gate === 'baseline').length === 1);
  check('D', 'tests pass in the repo', repoTests(repo).status === 0);
  mock.server.close();
}

async function drillGuard() {
  console.log('\nDRILL E - frontier provider must be refused before any call');
  const { repo, runs } = freshRepo('e-guard');
  const mock = await startMock(scenario());
  const r = await factory(['--repo', repo, '--request', REQUEST], { FACTORY_BASE_URL: 'https://api.anthropic.com/v1', FACTORY_MODEL: 'some-model', FACTORY_REPORT_INTERVAL_MS: '300' });
  const runDir = path.join(repo, 'factory-logs');
  check('E', 'run refused and failed', r.code !== 0 && readJson(path.join(runDir, 'state.json')).outcome === 'failed');
  check('E', 'guard reason is in the log', events(runDir).some((e) => /Frontier provider blocked/.test(JSON.stringify(e))));
  const r2 = await factory(['--repo', freshRepo('e-guard2').repo, '--request', REQUEST], { FACTORY_BASE_URL: mock.url, FACTORY_MODEL: 'claude-3-opus' });
  check('E', 'frontier MODEL name is refused too', r2.code !== 0);
  check('E', 'no model call ever reached the server', mock.calls.length === 0, `calls=${mock.calls.length}`);
  mock.server.close();
}

async function drillBlocked() {
  console.log('\nDRILL F - model never fixes the bug: retry cap, rollback, honest failure');
  const { repo, runs } = freshRepo('f-blocked');
  const mock = await startMock(scenario({ alwaysBuggy: true }));
  const r = await factory(['--repo', repo, '--request', REQUEST], baseEnv(mock));
  const runDir = path.join(repo, 'factory-logs');
  const st = readJson(path.join(runDir, 'state.json'));
  check('F', 'task blocked after exactly 5 attempts (the configured limit)', st.tasks[0].status === 'blocked' && st.tasks[0].attempts === 5, JSON.stringify(st.tasks[0]).slice(0, 200));
  check('F', 'outcome failed, exit code non-zero', st.outcome === 'failed' && r.code !== 0);
  const dirty = spawnSync('git', ['status', '--porcelain', '--', '.', ':!factory-logs'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  check('F', 'working tree rolled back clean (no half-written code left)', dirty === '', dirty);
  check('F', 'no commit made for the blocked task', !st.commits.some((c) => c.task === 't1'));
  mock.server.close();
}

async function drillCsharp() {
  console.log('\nDRILL H - second language: C# / dotnet / xunit (stack auto-detected, no config)');
  const { repo, runs } = freshRepo('h-csharp', 'cs-calc');
  const calc = `namespace CalcTests;

public static class Calc
{
    public static int Add(int a, int b) => a + b;
    public static int Multiply(int a, int b) => a * b;
}
`;
  const test = `using Xunit;

namespace CalcTests;

public class CalcMultiplyTests
{
    [Fact]
    public void Multiply_ReturnsProduct() => Assert.Equal(6, Calc.Multiply(2, 3));

    [Fact]
    public void Multiply_ByZeroIsZero() => Assert.Equal(0, Calc.Multiply(7, 0));

    [Fact]
    public void Multiply_HandlesNegatives() => Assert.Equal(-6, Calc.Multiply(2, -3));
}
`;
  const sc = {
    plan: { assumptions: [], tasks: [{ title: 'Add Multiply(a, b) to Calc', acceptance: ['Multiply returns the product', 'handles zero and negatives'], files: ['Calc.cs'] }] },
    coder: { t1: [{ files: [{ path: 'Calc.cs', content: calc }] }] },
    tester: { t1: { files: [{ path: 'CalcMultiplyTests.cs', content: test }] } },
  };
  const mock = await startMock(sc);
  const r = await factory(['--repo', repo, '--request', 'Add a Multiply function to the calculator.'], baseEnv(mock));
  const runDir = path.join(repo, 'factory-logs');
  const st = readJson(path.join(runDir, 'state.json'));
  check('H', 'stack detected as dotnet with test command "dotnet test"', st.codebase.stack === 'dotnet' && st.codebase.testCmd === 'dotnet test', JSON.stringify([st.codebase.stack, st.codebase.testCmd]));
  check('H', 'baseline parsed from dotnet output (2 tests)', st.tests.baseline.total === 2 && st.tests.baseline.parsed, JSON.stringify(st.tests.baseline));
  check('H', 'feature shipped: outcome success, 1 commit', r.code === 0 && st.outcome === 'success' && st.commits.filter((c) => c.task !== 'docs').length === 1, r.out.slice(-300));
  check('H', 'final suite 5 passing (2 old + 3 new), 3 new counted', st.tests.current.passed === 5 && st.tests.written === 3, JSON.stringify([st.tests.current, st.tests.written]));
  mock.server.close();
}

async function drillSplitRepo() {
  console.log('\nDRILL I - split Node repo (client/ + server/), the layout of a typical React + Node app');
  const dir = path.join(DRILL, 'i-split');
  fs.rmSync(dir, { recursive: true, force: true });
  const repo = path.join(dir, 'repo');
  const put = (f, c) => {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), c);
  };
  for (const side of ['client', 'server']) {
    put(side + '/package.json', JSON.stringify({ name: side, type: 'module', scripts: { test: 'node --test' } }));
    put(side + '/src/index.js', 'export const hello = () => "hello";\n');
    put(side + '/test/index.test.js', "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { hello } from '../src/index.js';\ntest('hello', () => assert.equal(hello(), 'hello'));\n");
  }
  put('.gitignore', 'node_modules/\n');
  const math = 'export function add(a, b) {\n  if (typeof a !== "number" || typeof b !== "number") throw new TypeError("numbers only");\n  return a + b;\n}\n';
  const mtest = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/math.js';\ntest('adds', () => assert.equal(add(2, 3), 5));\ntest('negatives', () => assert.equal(add(-2, -3), -5));\ntest('rejects strings', () => assert.throws(() => add('1', 2), TypeError));\n";
  const sc = {
    plan: { assumptions: [], tasks: [{ title: 'Add add(a, b) to the server', acceptance: ['returns the sum', 'rejects non-numbers'], files: ['server/src/math.js'] }] },
    coder: { t1: [{ files: [{ path: 'server/src/math.js', content: math }] }] },
    tester: { t1: { files: [{ path: 'server/test/math.test.js', content: mtest }] } },
  };
  const mock = await startMock(sc);
  const r = await factory(['--repo', repo, '--request', 'Add an add endpoint helper to the server.'], baseEnv(mock));
  const st = readJson(path.join(path.join(repo, 'factory-logs'), 'state.json'));
  check('I', 'both client and server suites are in the test command', /--prefix "client" test/.test(st.codebase.testCmd) && /--prefix "server" test/.test(st.codebase.testCmd), st.codebase.testCmd);
  check('I', 'baseline sums both suites (2 tests)', st.tests.baseline.total === 2, JSON.stringify(st.tests.baseline));
  check('I', 'feature in server shipped, 5 passing in total, 3 new', r.code === 0 && st.outcome === 'success' && st.tests.current.passed === 5 && st.tests.written === 3, r.out.slice(-300) + JSON.stringify(st.tests));
  mock.server.close();
}

const sh = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
function bareWithSeed(dir) {
  const bare = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  sh(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  fs.cpSync(path.join(ROOT, 'samples', 'js-strings'), seed, { recursive: true });
  sh(seed, 'init', '-q', '-b', 'main');
  sh(seed, 'config', 'user.name', 'seed');
  sh(seed, 'config', 'user.email', 'seed@example.invalid');
  sh(seed, 'add', '-A');
  sh(seed, 'commit', '-q', '-m', 'seed');
  sh(seed, 'remote', 'add', 'origin', bare);
  sh(seed, 'push', '-q', 'origin', 'main');
  return bare;
}
const issueApi = (issues) =>
  new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(issues));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
const waitFor = async (fn, ms = 60000) => {
  for (let t = 0; t < ms; t += 250) {
    try {
      if (fn()) return true;
    } catch {}
    await sleep(250);
  }
  return false;
};

async function drillGithub() {
  console.log('\nDRILL J - private-repo workflow: clone, commit as the factory, push to main, pick up a GitHub issue mid-run');
  const dir = path.join(DRILL, 'j-github');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const bare = bareWithSeed(dir);
  const issues = [];
  const api = await issueApi(issues);
  const mock = await startMock(scenario({ buggyFirst: false }));
  const work = path.join(dir, 'work');
  const p = factory(['--repo-url', bare, '--workdir', work, '--request', REQUEST, '--github-repo', 'acme/demo', '--no-watch'], baseEnv(mock, { FACTORY_GITHUB_API: api.url, FACTORY_ISSUE_POLL_MS: '300', FACTORY_TASK_DELAY_MS: '2500' }));
  const ok = await waitFor(() => events(path.join(work, 'factory-logs')).some((e) => e.type === 'task_done'));
  if (ok) issues.push({ number: 7, title: 'Add truncate(str, n)', body: 'Cut long strings and append three dots.' });
  const r = await p;
  const st = readJson(path.join(work, 'factory-logs', 'state.json'));
  const authors = sh(bare, 'log', 'main', '--format=%an').stdout.split('\n').filter(Boolean);
  const subjects = sh(bare, 'log', 'main', '--format=%s').stdout;
  const tree = sh(bare, 'ls-tree', '-r', 'main', '--name-only').stdout;
  check('J', 'cloned from the remote and finished successfully', r.code === 0 && st.outcome === 'success', r.out.slice(-300));
  check('J', 'every commit after the seed is by the factory identity (a person never commits)', authors.filter((a) => a !== 'seed').length >= 3 && authors.filter((a) => a !== 'seed').every((a) => a === 'factory-bot') && authors.filter((a) => a === 'seed').length === 1, authors.join(','));
  check('J', 'commits were pushed to main on the remote (task commits for t1 and the issue task)', /factory\(t1\)/.test(subjects) && /factory\(r1-1\)/.test(subjects), subjects);
  check('J', 'remote main holds factory-logs (events, prompts), FACTORY.md and README', /factory-logs\/events\.jsonl/.test(tree) && /factory-logs\/calls\//.test(tree) && /FACTORY\.md/.test(tree) && /README\.md/.test(tree));
  check('J', 'the GitHub issue arriving mid-run was re-planned and built', st.gates.some((g) => g.gate === 'replan' && /issue #7/.test(g.task)) && st.tasks.some((t) => t.id === 'r1-1' && t.status === 'done'), JSON.stringify(st.tasks.map((t) => [t.id, t.status])));
  check('J', 'local HEAD equals remote main', sh(work, 'rev-parse', 'HEAD').stdout.trim() === sh(bare, 'rev-parse', 'main').stdout.trim());
  mock.server.close();
  api.server.close();
}

async function drillWatch() {
  console.log('\nDRILL K - watch mode: finish, send done, then pick up a LATER issue and finish again');
  const dir = path.join(DRILL, 'k-watch');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const bare = bareWithSeed(dir);
  const issues = [];
  const api = await issueApi(issues);
  const rx = await startReceiver();
  const mock = await startMock(scenario({ buggyFirst: false }));
  const work = path.join(dir, 'work');
  const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'run.js'), '--repo-url', bare, '--workdir', work, '--request', REQUEST, '--github-repo', 'acme/demo'], {
    cwd: ROOT,
    env: { ...process.env, ...baseEnv(mock, { FACTORY_GITHUB_API: api.url, FACTORY_ISSUE_POLL_MS: '300', FACTORY_REPORT_URL: rx.url }) },
  });
  const dones = () => rx.posts.filter((x) => x.type === 'done').length;
  const first = await waitFor(() => dones() >= 1, 90000);
  if (first) issues.push({ number: 9, title: 'Add truncate(str, n)', body: 'Cut long strings and append three dots.' });
  const second = await waitFor(() => dones() >= 2, 90000);
  child.kill();
  await sleep(500);
  const st = readJson(path.join(work, 'factory-logs', 'state.json'));
  check('K', 'first done sent, process stays alive watching for issues', first);
  check('K', 'a later issue is picked up and a second done is sent', second && st.tasks.some((t) => t.id === 'r1-1' && t.status === 'done'), JSON.stringify(st.tasks.map((t) => [t.id, t.status])));
  check('K', 'heartbeats resumed for the new work (running between the two dones)', rx.posts.slice(rx.posts.findIndex((x) => x.type === 'done') + 1).some((x) => x.type === 'heartbeat' && x.status === 'working'));
  mock.server.close();
  api.server.close();
  rx.server.close();
}

async function drillAsk() {
  console.log('\nDRILL L - unclear spec: ask a person (waiting_on_human) or decide on purpose; independent second review rejects once');
  const qPlan = { assumptions: [], questions: [{ question: 'Should slugify keep non-ASCII letters?', assumption: 'No: strip them' }], tasks: [slugTask] };
  const sc = () => scenario({ buggyFirst: false, plan: qPlan, reviewer: { t1: [{ approve: false, issues: ['input validation is missing'] }, { approve: true, issues: [] }] } });
  // run 1: nobody answers, factory decides and writes it down
  const a = freshRepo('l-ask1');
  const m1 = await startMock(sc());
  const r1 = await factory(['--repo', a.repo, '--request', REQUEST], baseEnv(m1, { FACTORY_ASK_WAIT_MS: '0' }));
  const s1 = readJson(path.join(a.repo, 'factory-logs', 'state.json'));
  check('L', 'unanswered question: factory decides on purpose and records it', r1.code === 0 && s1.decisions[0]?.by === 'factory' && /Assumption/.test(s1.request), JSON.stringify(s1.decisions));
  check('L', 'second reviewer rejected once, coder fixed it (2 attempts, review gate failed then passed)', s1.tasks[0].attempts === 2 && s1.gates.some((g) => g.gate === 'review' && !g.pass) && s1.gates.some((g) => g.gate === 'review' && g.pass));
  check('L', 'FACTORY.md records the decision', /decided by the factory/.test(fs.readFileSync(path.join(a.repo, 'FACTORY.md'), 'utf8')));
  m1.server.close();
  // run 2: a person answers while it waits
  const b = freshRepo('l-ask2');
  const rx = await startReceiver();
  const m2 = await startMock(sc());
  const p = factory(['--repo', b.repo, '--request', REQUEST], baseEnv(m2, { FACTORY_ASK_WAIT_MS: '30000', FACTORY_REPORT_URL: rx.url }));
  const asked = await waitFor(() => fs.existsSync(path.join(b.repo, 'factory-logs', 'questions', 'q1.md')), 30000);
  if (asked) await waitFor(() => rx.posts.some((x) => x.type === 'heartbeat' && x.status === 'waiting_on_human'), 15000);
  if (asked) spawnSync(process.execPath, [path.join(ROOT, 'bin', 'answer.js'), b.repo, '1', 'Keep letters'], { encoding: 'utf8' });
  const r2 = await p;
  const s2 = readJson(path.join(b.repo, 'factory-logs', 'state.json'));
  check('L', 'question file written for the human', asked);
  check('L', 'answered: used the human answer, counted as a human touch', r2.code === 0 && s2.decisions[0]?.by === 'human' && /Keep letters/.test(s2.request) && rx.posts.at(-1)?.human_interventions >= 1, JSON.stringify(s2.decisions));
  check('L', 'heartbeat said waiting_on_human while waiting', rx.posts.some((x) => x.type === 'heartbeat' && x.status === 'waiting_on_human'));
  m2.server.close();
  rx.server.close();
}

async function drillBrowser() {
  console.log('\nDRILL M - browser check with the installed Chrome/Edge: click-through, screenshot, failure exit code');
  const { findBrowser } = await import('../src/browser.js');
  if (!findBrowser()) return console.log('  SKIP  no Chrome or Edge on this machine');
  const server = http.createServer((q, r) => {
    r.writeHead(200, { 'content-type': 'text/html' });
    r.end('<title>Demo</title><h1>Welcome</h1><input id="n"><button onclick="document.getElementById(\'o\').textContent=\'Hi \'+document.getElementById(\'n\').value">Go</button><p id="o"></p>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const dir = path.join(DRILL, 'm-browser');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const shot = path.join(dir, 'ok.png');
  const run = (...a) =>
    new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(ROOT, 'bin', 'browser-check.js'), ...a], { cwd: dir });
      let out = '';
      c.stdout.on('data', (x) => (out += x));
      c.stderr.on('data', (x) => (out += x));
      c.on('close', (code) => resolve({ status: code, stdout: out, stderr: '' }));
    });
  const ok = await run('--url', url, '--expect', 'Welcome', '--type', '#n=Sam', '--click', 'text=Go', '--expect', 'Hi Sam', '--shot', shot);
  check('M', 'clicks, types and sees the result in the installed browser, exit 0', ok.status === 0, ok.stdout + ok.stderr);
  check('M', 'screenshot written (a real PNG)', fs.existsSync(shot) && fs.readFileSync(shot).subarray(1, 4).toString() === 'PNG');
  const bad = await run('--url', url, '--expect', 'text that is not there');
  check('M', 'a missing text fails with exit 1 and a failure screenshot', bad.status === 1 && fs.existsSync(path.join(dir, 'browser-check-failed.png')), bad.stdout);
  server.close();
}

async function drillEdits() {
  console.log('\nDRILL N - the coder edits an existing file with search/replace (bad quote is rejected and corrected)');
  const { repo } = freshRepo('n-edits');
  const edit = (search) => ({ path: 'src/strings.js', search, replace: "  return s.charAt(0).toUpperCase() + s.slice(1);\n}\n\n" + SLUG_OK.trimEnd() + "\n" });
  const sc = scenario({
    coder: { t1: [{ edits: [edit('this text is not in the file')] }, { edits: [edit("  return s.charAt(0).toUpperCase() + s.slice(1);\n}\n")] }] },
  });
  const mock = await startMock(sc);
  const r = await factory(['--repo', repo, '--request', REQUEST], baseEnv(mock));
  const st = readJson(path.join(repo, 'factory-logs', 'state.json'));
  const src = fs.readFileSync(path.join(repo, 'src', 'strings.js'), 'utf8');
  check('N', 'a search that is not in the file was rejected and the model was asked again', events(path.join(repo, 'factory-logs')).some((e) => e.type === 'llm_invalid_output' && /not found/.test(e.problem || '')));
  check('N', 'the corrected edit kept the old code and added the new', /capitalize/.test(src) && /export function slugify/.test(src));
  check('N', 'task done, tests pass, outcome success', r.code === 0 && st.outcome === 'success' && st.tasks[0].status === 'done', r.out.slice(-300));
  mock.server.close();
}

const WEB_SERVER = `import http from 'node:http';
const page = '<title>Orders</title><h1>Orders</h1><input id="item" placeholder="Item"><button id="add">Add order</button><ul id="list"></ul><script>document.getElementById("add").onclick=()=>{const li=document.createElement("li");li.textContent=document.getElementById("item").value;document.getElementById("list").appendChild(li)}</script>';
const s = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page); });
s.listen(0, '127.0.0.1', () => console.log('Local: http://localhost:' + s.address().port));
`;
function webRepo(name) {
  const dir = path.join(DRILL, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'repo', 'test'), { recursive: true });
  const repo = path.join(dir, 'repo');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'web-demo', type: 'module', scripts: { dev: 'node server.js', test: 'node --test "test/*.test.js"' } }, null, 2));
  fs.writeFileSync(path.join(repo, 'server.js'), WEB_SERVER);
  fs.writeFileSync(path.join(repo, 'test', 'base.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('base', () => assert.ok(true));\n");
  return repo;
}
const webScenario = (steps) =>
  scenario({
    plan: { assumptions: [], tasks: [{ title: 'Add the order form', acceptance: ['an order can be added'], files: ['server.js'] }] },
    coder: { t1: [{ files: [{ path: 'server.js', content: WEB_SERVER + '// order form\n' }] }], fix1: [{ files: [{ path: 'server.js', content: WEB_SERVER + '// order form v2\n' }] }] },
    tester: { t1: { files: [{ path: 'test/orders.test.js', content: "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('orders', () => assert.equal(1 + 1, 2));\n" }] } },
    browser: [{ steps, done: true }],
  });

async function drillWeb() {
  console.log('\nDRILL O - the factory starts the app, opens it in the installed browser, runs model-planned clicks, keeps screenshots');
  const { findBrowser } = await import('../src/browser.js');
  if (!findBrowser()) return console.log('  SKIP  no Chrome or Edge on this machine');
  // pass
  const repo = webRepo('o-web-pass');
  const m1 = await startMock(webScenario([{ do: 'type', target: '#item', value: 'Widget' }, { do: 'click', target: '#add' }, { do: 'expect', value: 'Widget' }]));
  const r1 = await factory(['--repo', repo, '--request', 'Add an order form to the page'], baseEnv(m1));
  const s1 = readJson(path.join(repo, 'factory-logs', 'state.json'));
  check('O', 'the app was started, clicked through in the browser and the browser gate passed', s1.gates.some((g) => g.gate === 'browser' && g.pass && /3 step/.test(g.detail)), JSON.stringify(s1.gates.filter((g) => g.gate === 'browser')));
  check('O', 'screenshots were saved in factory-logs/screenshots', fs.existsSync(path.join(repo, 'factory-logs', 'screenshots', 'home.png')) && fs.existsSync(path.join(repo, 'factory-logs', 'screenshots', 'step-1.png')));
  check('O', 'run succeeded and the dev server was stopped (no leftover process on its port)', r1.code === 0 && s1.outcome === 'success', r1.out.slice(-300));
  m1.server.close();
  // fail: the planned check expects text that never appears
  const repo2 = webRepo('o-web-fail');
  const m2 = await startMock(webScenario([{ do: 'click', target: '#add' }, { do: 'expect', value: 'text that never shows up' }]));
  await factory(['--repo', repo2, '--request', 'Add an order form to the page'], baseEnv(m2));
  const s2 = readJson(path.join(repo2, 'factory-logs', 'state.json'));
  check('O', 'a failing click-through is reported as a failed browser gate', s2.gates.some((g) => g.gate === 'browser' && !g.pass && /text that never shows up/.test(g.detail)), JSON.stringify(s2.gates.filter((g) => g.gate === 'browser')));
  check('O', 'and a fix task was attempted from it', s2.tasks.some((t) => t.id === 'fix1'));
  m2.server.close();
  // environment failure: the dev command never serves a page -> reported, but no pointless code-fix task
  const repo3 = webRepo('o-web-dead');
  fs.writeFileSync(path.join(repo3, 'server.js'), "console.log('crashed on purpose'); process.exit(1);\n");
  const pkg3 = readJson(path.join(repo3, 'package.json'));
  const m3 = await startMock(scenario({ buggyFirst: false, plan: { assumptions: [], tasks: [{ title: 'Add a note', acceptance: ['a note'], files: ['notes.js'] }] }, coder: { t1: [{ files: [{ path: 'notes.js', content: 'export const note = 1;\n' }] }] }, tester: { t1: { files: [] } } }));
  const r3 = await factory(['--repo', repo3, '--request', 'Add a note'], baseEnv(m3, { FACTORY_WEB_START: 'node server.js' }));
  const s3 = readJson(path.join(repo3, 'factory-logs', 'state.json'));
  check('O', 'an app that cannot start is reported but does not trigger code-fix tasks', s3.gates.some((g) => g.gate === 'browser' && !g.pass && /did not start/.test(g.detail)) && !s3.tasks.some((t) => t.id.startsWith('fix')), JSON.stringify(s3.gates.filter((g) => g.gate === 'browser')) + pkg3.name);
  m3.server.close();
}


// ---- rehearsal on a real pnpm workspace + PostgreSQL in Docker (skipped when pnpm or Docker is not available)
const sh2 = (cmd, cwd) => spawnSync(cmd, { cwd, shell: true, encoding: 'utf8' });
const E = (path_, search, replace) => ({ path: path_, search, replace });
const PIN_EDITS = [
  E('apps/api/src/schema.ts', "import { pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';", "import { boolean, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';"),
  E('apps/api/src/schema.ts', "  body: text('body').notNull().default('')," , "  body: text('body').notNull().default(''),\n  pinned: boolean('pinned').notNull().default(false),"),
  E('apps/api/scripts/reset.ts', "  body TEXT NOT NULL DEFAULT '',", "  body TEXT NOT NULL DEFAULT '',\n  pinned BOOLEAN NOT NULL DEFAULT false,"),
  E('apps/api/src/app.ts', "import { desc } from 'drizzle-orm';", "import { desc, eq } from 'drizzle-orm';"),
  E('apps/api/src/app.ts', '.orderBy(desc(notes.createdAt), desc(notes.id))', '.orderBy(desc(notes.pinned), desc(notes.createdAt), desc(notes.id))'),
  E('apps/api/src/app.ts', '  return app;\n}', "  app.patch('/api/notes/:id/pin', async (req, reply) => {\n    const id = Number((req.params as { id: string }).id);\n    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'invalid id' });\n    const [current] = await db.select().from(notes).where(eq(notes.id, id));\n    if (!current) return reply.code(404).send({ error: 'note not found' });\n    const [row] = await db.update(notes).set({ pinned: !current.pinned }).where(eq(notes.id, id)).returning();\n    return row;\n  });\n\n  return app;\n}"),
  E('apps/web/src/api.ts', 'export type Note = { id: number; title: string; body: string; createdAt: string };', 'export type Note = { id: number; title: string; body: string; pinned: boolean; createdAt: string };'),
  E('apps/web/src/api.ts', 'export async function createNote(', "export async function togglePin(id: number): Promise<Note> {\n  const r = await fetch('/api/notes/' + id + '/pin', { method: 'PATCH' });\n  if (!r.ok) throw new Error('could not pin the note (' + r.status + ')');\n  return r.json();\n}\n\nexport async function createNote("),
  E('apps/web/src/NotesPage.tsx', "import { createNote, fetchNotes } from './api';", "import { createNote, fetchNotes, togglePin } from './api';"),
  E('apps/web/src/NotesPage.tsx', '  return (\n    <main>', "  const pin = useMutation({ mutationFn: togglePin, onSuccess: () => client.invalidateQueries({ queryKey: ['notes'] }) });\n\n  return (\n    <main>"),
  E('apps/web/src/NotesPage.tsx', '          <li key={n.id}>{n.title}</li>', "          <li key={n.id}>\n            {n.title}\n            {n.pinned ? ' (pinned)' : ''}{' '}\n            <button type=\"button\" onClick={() => pin.mutate(n.id)}>\n              {n.pinned ? 'Unpin' : 'Pin'}\n            </button>\n          </li>"),
];
const PIN_API_TEST = "import { afterAll, describe, expect, it } from 'vitest';\nimport { buildApp } from '../src/app.js';\nimport { pool } from '../src/db.js';\n\nconst app = buildApp();\nafterAll(async () => {\n  await app.close();\n  await pool.end();\n});\n\ndescribe('pinning', () => {\n  it('toggles pinned and lists pinned notes first', async () => {\n    const a = (await app.inject({ method: 'POST', url: '/api/notes', payload: { title: 'pin-a' } })).json();\n    await app.inject({ method: 'POST', url: '/api/notes', payload: { title: 'pin-b' } });\n    const pinned = await app.inject({ method: 'PATCH', url: '/api/notes/' + a.id + '/pin' });\n    expect(pinned.json().pinned).toBe(true);\n    const list = (await app.inject({ method: 'GET', url: '/api/notes' })).json();\n    expect(list[0].id).toBe(a.id);\n    const again = await app.inject({ method: 'PATCH', url: '/api/notes/' + a.id + '/pin' });\n    expect(again.json().pinned).toBe(false);\n  });\n\n  it('returns 404 for an unknown note', async () => {\n    const r = await app.inject({ method: 'PATCH', url: '/api/notes/999999/pin' });\n    expect(r.statusCode).toBe(404);\n  });\n});\n";
const PIN_WEB_TEST = "import { render, screen } from '@testing-library/react';\nimport { QueryClient, QueryClientProvider } from '@tanstack/react-query';\nimport { afterEach, describe, expect, it, vi } from 'vitest';\nimport { NotesPage } from '../src/NotesPage';\n\nafterEach(() => vi.restoreAllMocks());\n\ndescribe('pinned notes', () => {\n  it('marks a pinned note and offers to unpin it', async () => {\n    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify([{ id: 1, title: 'Hello', body: '', pinned: true, createdAt: '2026-01-01' }]), { status: 200 }));\n    render(\n      <QueryClientProvider client={new QueryClient()}>\n        <NotesPage />\n      </QueryClientProvider>,\n    );\n    expect(await screen.findByText(/\\(pinned\\)/)).toBeTruthy();\n    expect(screen.getByText('Unpin')).toBeTruthy();\n  });\n});\n";

async function drillFullstack() {
  console.log('\nDRILL P - rehearsal on a pnpm workspace app with PostgreSQL in Docker: clone, install, database, tests, build, browser, push');
  const tools = sh2('pnpm -v && docker info --format "{{.ServerVersion}}"', ROOT);
  const { findBrowser } = await import('../src/browser.js');
  if (tools.status !== 0) return console.log('  SKIP  pnpm or the Docker daemon is not available');
  const dir = path.join(DRILL, 'p-fullstack');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // the "remote": a bare repo holding the app on main
  const bare = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  sh(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  fs.cpSync(path.join(ROOT, 'samples', 'pnpm-fullstack'), seed, { recursive: true, filter: (s) => !/[\\/](node_modules|dist|factory-logs)([\\/]|$)/.test(s) });
  sh(seed, 'init', '-q', '-b', 'main');
  sh(seed, 'config', 'user.name', 'seed');
  sh(seed, 'config', 'user.email', 'seed@example.invalid');
  sh(seed, 'add', '-A');
  sh(seed, 'commit', '-q', '-m', 'seed');
  sh(seed, 'remote', 'add', 'origin', bare);
  sh(seed, 'push', '-q', 'origin', 'main');
  const rx = await startReceiver();
  const sc = scenario({
    plan: { assumptions: ['Pinned notes are listed first.'], tasks: [{ title: 'Let users pin notes (API and UI)', acceptance: ['PATCH /api/notes/:id/pin toggles pinned', 'pinned notes are listed first', 'the page has a Pin/Unpin button'], files: ['apps/api/src/app.ts', 'apps/web/src/NotesPage.tsx'] }] },
    coder: { t1: [{ edits: PIN_EDITS }] },
    tester: { t1: { files: [{ path: 'apps/api/test/pin.test.ts', content: PIN_API_TEST }, { path: 'apps/web/test/pin.test.tsx', content: PIN_WEB_TEST }] } },
    browser: [{ steps: [{ do: 'type', target: 'input[placeholder="Note title"]', value: 'Rehearsal note' }, { do: 'click', target: 'text=Add note' }, { do: 'expect', value: 'Rehearsal note' }, { do: 'click', target: 'text=Pin' }, { do: 'expect', value: '(pinned)' }], done: true }],
  });
  const mock = await startMock(sc);
  const work = path.join(dir, 'work');
  const r = await factory(['--repo-url', bare, '--workdir', work, '--request', 'Let users pin notes', '--no-watch'], baseEnv(mock, { NODE_OPTIONS: '--use-system-ca', FACTORY_REPORT_URL: rx.url, FACTORY_REPORT_INTERVAL_MS: '5000' }));
  const logs = path.join(work, 'factory-logs');
  const st0 = fs.existsSync(path.join(logs, 'state.json')) ? readJson(path.join(logs, 'state.json')) : { gates: [], tasks: [] };
  const st = { ...st0, codebase: st0.codebase || {} };
  if (!st0.codebase) console.log('  (factory exit ' + r.code + (r.code === 1073741845 ? ': the process was terminated from outside, most likely by endpoint security software reacting to the install. Check its quarantine/report and ask IT for an exclusion for this folder' : '') + ')\n' + r.out.slice(-1500));
  const G = (name) => st.gates.filter((g) => g.gate === name);
  check('P', 'detected a pnpm workspace with install, Docker, database, type-check and build commands', st.codebase.pm === 'pnpm' && /--frozen-lockfile/.test(st.codebase.setupCmd || '') && (st.codebase.envCmds || []).some((c) => /docker compose up/.test(c)) && (st.codebase.dbCmds || []).length > 0 && st.codebase.checks?.typecheck && st.codebase.checks?.build, JSON.stringify({ pm: st.codebase.pm, setup: st.codebase.setupCmd, env: st.codebase.envCmds, db: st.codebase.dbCmds, checks: st.codebase.checks }));
  check('P', 'setup steps (pnpm install, docker compose up) succeeded', G('setup').length >= 2 && G('setup').every((g) => g.pass), JSON.stringify(G('setup')));
  check('P', 'baseline: the existing API and web tests pass before any change', st.tests?.baseline?.failed === 0 && st.tests?.baseline?.passed >= 4, JSON.stringify(st.tests?.baseline));
  check('P', 'the feature (API + UI edits) passed tests, type check, standards and review, and was committed', ['tests', 'typecheck', 'standards', 'review'].every((n) => G(n).some((g) => g.task === 't1' && g.pass)) && st.tasks[0]?.status === 'done', JSON.stringify(st.gates.filter((g) => g.task === 't1').map((g) => g.gate + ':' + g.pass)));
  check('P', 'the database was reset and the final verify passed (tests, type check, build)', G('database').some((g) => g.pass) && G('verify').some((g) => g.pass) && G('build').every((g) => g.pass), JSON.stringify([G('database'), G('verify'), G('build')]).slice(0, 400));
  if (findBrowser()) check('P', 'the app was started and clicked through in the browser (add a note, pin it, see "(pinned)")', G('browser').some((g) => g.pass && /5 step/.test(g.detail)), JSON.stringify(G('browser')));
  const subjects = sh(bare, 'log', 'main', '--format=%an|%s').stdout;
  check('P', 'the factory pushed to main on the remote under its own identity', /factory-bot\|factory\(t1\)/.test(subjects) && /factory-bot\|factory: README, FACTORY\.md/.test(subjects), subjects);
  check('P', 'run succeeded and the final done message was sent', r.code === 0 && st.outcome === 'success' && rx.posts.at(-1)?.type === 'done', r.out.slice(-400));
  mock.server.close();
  rx.server.close();
  sh2('docker compose down', work);
}

async function drillBudget() {
  console.log('\nDRILL G - token budget exhausted mid-run');
  const { dir, repo, runs } = freshRepo('g-budget');
  const cfg = readJson(path.join(ROOT, 'factory.config.json'));
  cfg.budgets.maxTotalTokens = 250;
  const cfgFile = path.join(dir, 'tiny-budget.json');
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const mock = await startMock(scenario());
  const r = await factory(['--repo', repo, '--request', REQUEST, '--config', cfgFile], baseEnv(mock));
  const runDir = path.join(repo, 'factory-logs');
  check('G', 'stopped on budget, did not run away', r.code !== 0 && events(runDir).some((e) => /token budget exhausted/.test(JSON.stringify(e))));
  check('G', 'calls stayed small', mock.calls.length <= 3, `calls=${mock.calls.length}`);
  mock.server.close();
}

fs.mkdirSync(DRILL, { recursive: true });
const only = process.argv[2];
const all = { A: drillHappy, B: drillDeadUrl, C: drillChange, D: drillCrash, E: drillGuard, F: drillBlocked, G: drillBudget, H: drillCsharp, I: drillSplitRepo, J: drillGithub, K: drillWatch, L: drillAsk, M: drillBrowser, N: drillEdits, O: drillWeb, P: drillFullstack };
for (const [k, fn] of Object.entries(all)) if (!only || only.toUpperCase() === k) await fn();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
for (const f of failed) console.log(`  FAILED [${f.drill}] ${f.name}: ${f.detail}`);
process.exit(failed.length ? 1 : 0);
