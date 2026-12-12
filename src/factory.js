import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT } from './config.js';
import { Logger } from './log.js';
import { LLM, FatalError } from './llm.js';
import { Reporter } from './report.js';
import { git, run, parseTests, Workspace, trunc, detectStack, failureDigest } from './tools.js';
import { explore } from './agents/explorer.js';
import { plan } from './agents/planner.js';
import { code } from './agents/coder.js';
import { writeTests } from './agents/tester.js';
import { checkStandards } from './agents/standards.js';
import { reviewDiff } from './agents/reviewer.js';
import { readmeSection, factoryMd } from './docs.js';
import { webCheck } from './webcheck.js';
import { noSunset, NO_SUNSET_RULE } from './context.js';
import * as gh from './github.js';

const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The orchestrator: owns state, gates, retries, budgets, git, GitHub, recovery and reporting.
//
// setup -> explore -> baseline -> plan -> build loop -> verify -> docs -> done
//   build loop, per task:  code -> tests -> type check -> standards -> second review -> commit -> push
//   new GitHub issues / inbox files / change requests re-plan between tasks.
// Everything the factory writes about itself goes to <repo>/factory-logs/ and is committed.
export async function runFactory(opts) {
  const config = loadConfig(opts.config);
  const b = config.budgets;
  const token = process.env.FACTORY_GITHUB_TOKEN || process.env.GITHUB_TOKEN || '';
  const resuming = Boolean(opts.resume);

  // ---- locate the repository (clone it, or use a local folder) and the log folder
  let repo;
  let runDir;
  let state;
  if (resuming) {
    const target = path.resolve(opts.resume);
    runDir = fs.existsSync(path.join(target, 'state.json')) ? target : path.join(target, 'factory-logs');
    state = JSON.parse(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8'));
    repo = state.repo;
  } else {
    if (opts.repoUrl) {
      const dest = path.resolve(opts.workdir || path.join(ROOT, 'work', `${gh.repoName(opts.repoUrl)}-${stamp()}`));
      const c = gh.clone(opts.repoUrl, dest, token);
      if (!c.ok) throw new Error(`could not clone the repository: ${c.error}`);
      repo = dest;
    } else repo = path.resolve(opts.repo);
    runDir = path.join(repo, 'factory-logs');
    const ghRepo = opts.githubRepo ? (([owner, name]) => ({ owner, name }))(opts.githubRepo.split('/')) : gh.parseGithub(opts.repoUrl || '');
    state = {
      runId: `run-${stamp()}`,
      repo,
      request: opts.request,
      remote: opts.repoUrl ? { url: opts.repoUrl, github: ghRepo } : null,
      stage: 'setup',
      status: 'working',
      now: 'starting',
      outcome: null,
      startedAt: new Date().toISOString(),
      branch: null,
      codebase: null,
      setupDone: false,
      assumptions: [],
      decisions: [],
      tasks: [],
      commits: [],
      gates: [],
      inboxSeen: [],
      issuesSeen: [],
      inflight: [],
      replans: 0,
      docsDone: 0,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0, cost: 0, byModel: {} },
      tests: { baseline: null, current: null, written: 0 },
      baseChecks: {},
    };
  }
  fs.mkdirSync(path.join(runDir, 'inbox'), { recursive: true });
  const statePath = path.join(runDir, 'state.json');
  const save = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  const log = new Logger(runDir);
  const ws = new Workspace(repo);
  const llm = new LLM({ config, log, state });
  const reporter = new Reporter({ config, state, log, runDir });
  const ident = ['-c', `user.name=${config.gitIdentity.name}`, '-c', `user.email=${config.gitIdentity.email}`, '-c', 'commit.gpgsign=false'];
  let runStart = Date.now();
  let crashCounter = 0;
  const remote = state.remote;

  const setNow = (text, status) => {
    state.now = text;
    if (status) state.status = status;
  };
  const setStage = (s) => {
    state.stage = s;
    log.event('stage', { stage: s });
    save();
    reporter.beat();
  };
  const gate = (name, pass, detail = '', task = '') => {
    state.gates.push({ ts: new Date().toISOString(), gate: name, task, pass, detail: trunc(detail, 300) });
    log.event('gate', { gate: name, task, pass, detail: trunc(detail, 200) });
  };

  // ---- running things
  async function runTests() {
    if (!state.codebase.testCmd) {
      const parsed = { passed: 0, failed: 1, total: 1, parsed: false };
      state.tests.current = parsed;
      return { code: 1, out: 'no test command configured', timedOut: false, ms: 0, parsed };
    }
    const res = await run(state.codebase.testCmd, repo, b.commandTimeoutMs);
    const parsed = parseTests(res.out, res.code);
    state.tests.current = parsed;
    if (state.tests.baseline) state.tests.written = Math.max(0, parsed.total - state.tests.baseline.total);
    log.event('tests_run', { code: res.code, ...parsed, timedOut: res.timedOut, ms: res.ms });
    save();
    return { ...res, parsed };
  }
  async function runCheck(name) {
    const cmd = state.codebase.checks?.[name];
    if (!cmd) return null;
    const res = await run(cmd, repo, b.commandTimeoutMs);
    log.event('check_run', { check: name, code: res.code, ms: res.ms });
    return res;
  }
  async function resetDatabase() {
    for (const cmd of state.codebase.dbCmds || []) {
      const r = await run(cmd, repo, b.commandTimeoutMs);
      gate('database', r.code === 0, `${cmd} -> exit ${r.code}${r.code ? ': ' + trunc(r.out, 200) : ''}`);
    }
  }

  const stageDiff = (paths) => {
    git(repo, 'add', '--', ...paths);
    return git(repo, 'diff', '--cached').stdout;
  };
  function writeFiles(files) {
    const written = [];
    for (const f of files) {
      try {
        written.push({ path: ws.write(f.path, f.content), content: f.content });
      } catch (e) {
        log.event('write_rejected', { path: f.path, error: e.message });
      }
    }
    state.inflight = ws.paths();
    save();
    return written;
  }
  function pushIfRemote() {
    if (!remote) return;
    const r = gh.push(repo, state.branch, token);
    gate('push', r.ok, r.ok ? state.branch : r.out);
    if (!r.ok) log.event('push_failed', { error: trunc(r.out, 300) });
  }
  function commitAll(message) {
    git(repo, 'add', '-A', '--', 'factory-logs');
    const c = git(repo, ...ident, 'commit', '-q', '-m', message);
    if (c.code !== 0) return null;
    return git(repo, 'rev-parse', '--short', 'HEAD').stdout.trim();
  }

  // ---- asking when the request is unclear (or deciding on purpose, and writing it down)
  async function askQuestions(questions = []) {
    for (const q of questions) {
      const n = state.decisions.length + 1;
      const dir = path.join(runDir, 'questions');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `q${n}.md`), `# Question ${n}\n\n${q.question}\n\nIf nobody answers, the factory will assume: ${q.assumption || '(its best judgement)'}\n\nAnswer with: node bin/answer.js "${repo}" ${n} "your answer"\n`);
      log.event('question', { n, question: q.question, assumption: q.assumption });
      let answer = '';
      if (config.ask.waitMs > 0) {
        setNow(`Waiting for an answer to: ${trunc(q.question, 80)}`, 'waiting_on_human');
        reporter.beat();
        const file = path.join(runDir, 'answers', `${n}.md`);
        const until = Date.now() + config.ask.waitMs;
        while (Date.now() < until && !fs.existsSync(file)) await sleep(Math.min(1000, config.ask.waitMs));
        if (fs.existsSync(file)) answer = fs.readFileSync(file, 'utf8').trim();
        setNow('Continuing', 'working');
      }
      const by = answer ? 'human' : 'factory';
      state.decisions.push({ n, question: q.question, answer: answer || q.assumption || 'proceed with best judgement', by });
      if (answer) state.request += `\nClarification: ${q.question} -> ${answer}`;
      else if (q.assumption) state.request += `\nAssumption (unanswered question "${q.question}"): ${q.assumption}`;
      gate('decision', true, `${by}: ${q.question} -> ${answer || q.assumption}`);
    }
    save();
  }

  // ---- doing one task
  async function executeTask(task, seedFeedback = '', skipTester = false) {
    task.status = 'in_progress';
    task.attempts = 0;
    setNow(`Working on ${task.id}: ${trunc(task.title, 80)}`, 'working');
    save();
    const t0 = Date.now();
    let feedback = seedFeedback;
    let testsWritten = skipTester;
    for (let attempt = 1; attempt <= b.maxRetriesPerTask; attempt++) {
      if (Date.now() - t0 > b.taskTimeoutMs) {
        feedback = 'task timeout';
        break;
      }
      task.attempts = attempt;
      log.event('attempt', { task: task.id, attempt });
      setNow(`Writing code for ${task.id} (attempt ${attempt})`);
      const impl = await code({ llm, ws, codebase: state.codebase, request: state.request, task, feedback });
      const written = writeFiles(impl.files);
      if (!written.length && impl.files.length) {
        feedback = 'None of your file paths were accepted (paths must be relative and inside the repo).';
        continue;
      }
      if (!impl.files.length) log.event('coder_no_change', { task: task.id, attempt }); // unchanged retry: re-run the gates on the current files
      if (!testsWritten) {
        setNow(`Writing tests for ${task.id}`);
        try {
          const t = await writeTests({ llm, ws, codebase: state.codebase, task, written });
          writeFiles(t.files);
          testsWritten = true;
        } catch (e) {
          if (e instanceof FatalError) throw e;
          log.event('tester_failed', { task: task.id, error: e.message });
        }
      }
      setNow(`Running tests for ${task.id}`);
      const res = await runTests();
      if (res.code !== 0) {
        feedback = `The test command "${state.codebase.testCmd}" failed (exit ${res.code}${res.timedOut ? ', TIMED OUT' : ''}). What failed:\n${failureDigest(res.out, 6000)}`;
        gate('tests', false, `exit ${res.code}`, task.id);
        continue;
      }
      gate('tests', true, `${res.parsed.passed} passed`, task.id);
      if (state.baseChecks.typecheck === 0) {
        setNow(`Type-checking ${task.id}`);
        const tc = await runCheck('typecheck');
        if (tc && tc.code !== 0) {
          feedback = `The type check "${state.codebase.checks.typecheck}" failed:\n${trunc(tc.out, 3000)}`;
          gate('typecheck', false, `exit ${tc.code}`, task.id);
          continue;
        }
        if (tc) gate('typecheck', true, 'clean', task.id);
      }
      const diff = stageDiff(ws.paths());
      setNow(`Checking standards for ${task.id}`);
      const std = await checkStandards({
        llm,
        log,
        diff,
        task,
        sunset: (state.codebase.frameworks || []).includes('sunset-ui'),
        noSunset: noSunset(),
        readFile: (p) => ws.read(p),
        extraRules: noSunset() ? NO_SUNSET_RULE : state.codebase.sunsetRules || '',
      });
      if (!std.pass) {
        git(repo, 'reset', '-q');
        feedback = `Standards violations:\n${std.violations.map((v) => `- ${v.rule}: ${v.detail}`).join('\n')}`;
        gate('standards', false, feedback, task.id);
        continue;
      }
      gate('standards', true, std.source, task.id);
      setNow(`Second review of ${task.id}`);
      const rev = await reviewDiff({ llm, log, request: state.request, task, diff });
      if (!rev.approve) {
        git(repo, 'reset', '-q');
        feedback = `An independent reviewer rejected the change:\n${rev.issues.map((i) => `- ${i}`).join('\n')}`;
        gate('review', false, feedback, task.id);
        continue;
      }
      gate('review', true, rev.source, task.id);
      const hash = commitAll(`factory(${task.id}): ${task.title}`);
      if (!hash) {
        git(repo, 'reset', '-q');
        feedback = 'git commit failed (nothing staged?)';
        continue;
      }
      state.commits.push({ task: task.id, hash, title: task.title });
      ws.commit();
      state.inflight = [];
      task.status = 'done';
      log.event('task_done', { task: task.id, hash, attempts: attempt });
      save();
      pushIfRemote();
      return;
    }
    ws.revert();
    git(repo, 'reset', '-q');
    state.inflight = [];
    task.status = 'blocked';
    task.reason = trunc(feedback, 500);
    setNow(`${task.id} is blocked`, 'blocked');
    gate('task', false, `blocked after ${task.attempts} attempts: ${feedback}`, task.id);
    save();
  }

  // ---- new work arriving: inbox files and GitHub issues
  async function replanWith(change, label) {
    log.event('change_request', { source: label, text: trunc(change, 150) });
    state.replans += 1;
    setNow(`Re-planning for ${label}`, 'working');
    const kept = state.tasks.filter((t) => t.status !== 'pending');
    const done = state.tasks.filter((t) => t.status === 'done');
    const p = await plan({ llm, log, config, request: state.request, codebase: state.codebase, done, change, prefix: `r${state.replans}-` });
    state.tasks = [...kept, ...p.tasks];
    state.assumptions.push(...p.assumptions.map((a) => `[${label}] ${a}`));
    await askQuestions(p.questions);
    gate('replan', true, `${p.tasks.length} new task(s)`, label);
    save();
  }
  async function checkInbox() {
    const dir = path.join(runDir, 'inbox');
    for (const f of fs.readdirSync(dir).sort()) {
      if (state.inboxSeen.includes(f) || !/\.(md|txt)$/i.test(f)) continue;
      const change = fs.readFileSync(path.join(dir, f), 'utf8').trim();
      state.inboxSeen.push(f);
      if (change) await replanWith(change, `inbox ${f}`);
    }
  }
  let lastPoll = 0;
  async function pollIssues(force = false) {
    // GitHub allows only 60 API calls an hour without a token: poll slower rather than get blocked
    const every = token || !/api\.github\.com/.test(config.github.apiBase) ? config.github.pollMs : Math.max(config.github.pollMs, 90000);
    if (!remote?.github || (!force && Date.now() - lastPoll < every)) return 0;
    lastPoll = Date.now();
    let issues;
    try {
      issues = await gh.listIssues({ ...remote.github, token, apiBase: config.github.apiBase });
    } catch (e) {
      log.event('issues_poll_failed', { error: e.message });
      return 0;
    }
    if (!state.issuesBaselined) {
      // issues that exist at the start are not "arriving during the run" unless asked for
      state.issuesBaselined = true;
      if (!config.github.includeExisting) {
        state.issuesSeen.push(...issues.map((i) => i.number));
        log.event('issues_baseline', { existing: issues.length });
        save();
        return 0;
      }
    }
    let n = 0;
    for (const i of issues) {
      if (state.issuesSeen.includes(i.number)) continue;
      state.issuesSeen.push(i.number);
      n += 1;
      await replanWith(`GitHub issue #${i.number}: ${i.title}\n\n${i.body}`.trim(), `issue #${i.number}`);
    }
    return n;
  }

  // ---- the build loop (runs again whenever new work arrives)
  async function buildLoop() {
    runStart = Date.now();
    let stop = '';
    for (;;) {
      if (Date.now() - runStart > b.runTimeoutMs) {
        stop = 'run timeout';
        break;
      }
      await checkInbox();
      await pollIssues();
      const next = state.tasks.find((t) => t.status === 'pending');
      if (!next) break;
      try {
        await executeTask(next);
      } catch (e) {
        if (e instanceof FatalError) {
          stop = e.message;
          ws.revert();
          git(repo, 'reset', '-q');
          next.status = 'pending';
          break;
        }
        log.event('task_error', { task: next.id, error: e.message });
        ws.revert();
        git(repo, 'reset', '-q');
        next.status = 'blocked';
        next.reason = e.message;
        save();
      }
      crashCounter += 1;
      if (process.env.FACTORY_CRASH_AFTER_TASKS && crashCounter >= Number(process.env.FACTORY_CRASH_AFTER_TASKS)) {
        log.event('simulated_crash', { after: crashCounter });
        process.exit(42);
      }
      if (process.env.FACTORY_TASK_DELAY_MS) await sleep(Number(process.env.FACTORY_TASK_DELAY_MS));
    }
    if (stop) {
      log.event('run_stopped_early', { reason: stop });
      state.status = 'blocked';
      setNow(`Stopped: ${stop}`);
      for (const t of state.tasks) if (t.status === 'pending') t.status = 'skipped';
    }
    return stop;
  }

  // ---- final verification: fresh database, tests, type check, build, browser tests
  async function verify() {
    setStage('verify');
    const base = state.tests.baseline;
    let ok = true;
    for (let round = 0; round <= (b.verifyFixRounds ?? 2); round++) {
      setNow(round ? `Re-verifying (round ${round + 1})` : 'Final verification');
      await resetDatabase();
      const res = await runTests();
      const cur = res.parsed;
      const testsOk = res.code === 0 || (cur.failed <= base.failed && cur.passed >= base.passed);
      const problems = [];
      if (!testsOk) problems.push(`Tests fail ("${state.codebase.testCmd}"):\n${failureDigest(res.out, 4000)}`);
      for (const name of ['typecheck', 'build']) {
        const r = await runCheck(name);
        if (!r) continue;
        const was = state.baseChecks[name];
        if (r.code !== 0 && was === 0) problems.push(`${name} fails ("${state.codebase.checks[name]}"):\n${trunc(r.out, 3000)}`);
        gate(name, r.code === 0 || was !== 0, `final exit ${r.code}${was !== 0 ? ' (was already failing at baseline)' : ''}`);
      }
      // the app itself, in a real browser: only when everything else is green and something was built
      const built = state.tasks.filter((t) => t.status === 'done' && !t.id.startsWith('fix'));
      if (!problems.length && built.length) {
        setNow('Checking the app in a browser');
        const w = await webCheck({ repo, codebase: state.codebase, config, llm, log, request: state.request, doneTasks: built, outDir: path.join(runDir, 'screenshots'), rounds: round ? 1 : undefined });
        gate('browser', w.ok, w.ran ? `${w.steps.length} step(s) ok${w.ok ? '' : '; ' + w.problems[0].split('\n')[0]}${w.shots.length ? '; screenshots in factory-logs/screenshots' : ''}` : `skipped: ${w.skipped}`);
        if (!w.startFailed) problems.push(...w.problems);
      }
      gate('verify', problems.length === 0, problems.length ? problems.map((p) => p.split('\n')[0]).join('; ') : `${cur.passed} passing (baseline ${base.passed})`);
      ok = problems.length === 0;
      if (ok || round >= (b.verifyFixRounds ?? 2)) break;
      const fix = { id: `fix${round + 1}`, title: 'Fix failing verification', acceptance: ['all tests, the type check, the build and the browser check pass'], files: [], status: 'pending', attempts: 0 };
      state.tasks.push(fix);
      await executeTask(fix, problems.join('\n\n'), true);
    }
    if (state.codebase.checks?.e2e) {
      setNow('Running browser tests');
      const e2e = await run(state.codebase.checks.e2e, repo, b.commandTimeoutMs * 2);
      const p = parseTests(e2e.out, e2e.code);
      gate('e2e', e2e.code === 0, `browser tests exit ${e2e.code}: ${p.passed} passed, ${p.failed} failed`);
    }
    return ok;
  }

  // ---- finishing: outcome, documents, commit, push, done
  async function finish() {
    const stopped = state.status === 'blocked';
    const ok = await verify();
    const done = state.tasks.filter((t) => t.status === 'done').length;
    state.outcome = ok && done === state.tasks.length ? 'success' : ok && done > 0 ? 'partial' : 'failed';
    setStage('docs');
    setNow('Writing README, FACTORY.md and logs');
    const fresh = state.tasks.filter((t) => t.status === 'done').slice(state.docsDone);
    if (fresh.length) {
      const stat = git(repo, 'diff', '--stat', 'HEAD~' + Math.min(fresh.length, Math.max(1, state.commits.length - 1)), 'HEAD').stdout;
      const section = await readmeSection({ llm, log, state, tasks: fresh, diffStat: stat });
      const readme = ws.read('README.md');
      ws.write('README.md', (readme ? readme.replace(/\s*$/, '\n\n') : '') + section);
      state.docsDone = state.tasks.filter((t) => t.status === 'done').length;
    }
    let humanNotes = [];
    try {
      humanNotes = fs.readFileSync(path.join(runDir, 'human-input.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => {
        const r = JSON.parse(l);
        return `${r.ts.slice(11, 19)} ${r.who}: ${r.note}`;
      });
    } catch {}
    state.stage = 'done';
    state.status = stopped ? 'blocked' : 'done';
    ws.write('FACTORY.md', factoryMd({ state, config, log, humanNotes }));
    writeSummary();
    save();
    git(repo, 'add', '--', 'README.md', 'FACTORY.md');
    const hash = commitAll('factory: README, FACTORY.md and logs');
    if (hash) state.commits.push({ task: 'docs', hash, title: 'docs and logs' });
    ws.commit();
    save();
    pushIfRemote();
    log.event('run_finished', { outcome: state.outcome, done, total: state.tasks.length, tokens: state.usage.totalTokens });
    setNow(`Finished: ${state.outcome}`);
    await reporter.done();
  }

  // ---- go
  try {
    log.event(resuming ? 'run_resumed' : 'run_started', { runId: state.runId, repo, model: config.llm.model, remote: Boolean(remote) });
    await reporter.start();

    if (!fs.existsSync(path.join(repo, '.git'))) {
      git(repo, 'init', '-q');
      git(repo, 'add', '-A');
      git(repo, ...ident, 'commit', '-q', '-m', 'factory: initial snapshot');
      log.event('git_initialised', { repo });
    }
    if (resuming) {
      for (const rel of state.inflight) {
        const tracked = git(repo, 'ls-files', '--error-unmatch', rel).code === 0;
        if (tracked) git(repo, 'checkout', '--', rel);
        else fs.rmSync(path.join(repo, rel), { force: true });
      }
      if (state.inflight.length) log.event('resume_cleanup', { files: state.inflight });
      state.inflight = [];
      for (const t of state.tasks) if (t.status === 'in_progress') t.status = 'pending';
      state.status = 'working';
      save();
    } else {
      state.branch = gh.currentBranch(repo);
      const dirty = git(repo, 'status', '--porcelain').stdout.split('\n').filter((l) => l.trim() && !l.includes('factory-logs')).join('\n');
      if (dirty) log.event('warning', { msg: 'target repo has uncommitted changes', files: trunc(dirty, 200) });
      save();
    }

    // 1. setup: dependencies, database
    if (!state.setupDone) {
      setStage('setup');
      setNow('Installing dependencies and starting the database');
      const det = detectStack(repo);
      const cmds = process.env.FACTORY_ENV_SETUP ? process.env.FACTORY_ENV_SETUP.split(';;').map((s) => s.trim()).filter(Boolean) : [det.setupCmd, ...(det.envCmds || [])].filter(Boolean);
      // A repo that ships .env.example but git-ignores .env needs the copy before its database and dev commands work.
      // Only done when .env is ignored, so the copy can never be committed.
      const envEx = path.join(repo, '.env.example'), envFile = path.join(repo, '.env');
      if (fs.existsSync(envEx) && !fs.existsSync(envFile) && git(repo, 'check-ignore', '-q', '.env').code === 0) {
        fs.copyFileSync(envEx, envFile);
        log.event('setup', { cmd: 'cp .env.example .env', code: 0 });
      }
      for (const cmd of cmds) {
        const s = await run(cmd, repo, b.commandTimeoutMs * 2);
        log.event('setup', { cmd, code: s.code });
        gate('setup', s.code === 0, s.code === 0 ? cmd : `${cmd} failed (a 401 from the private registry means the registry token in ~/.npmrc is missing or expired): ${trunc(s.out, 400)}`);
      }
      state.setupDone = true;
      save();
    }

    // 2. explore: understand the code before planning (after install, so package rules are readable)
    if (!state.codebase) {
      setStage('explore');
      setNow('Reading the codebase');
      state.codebase = await explore({ repo, config, llm, log });
      log.event('explored', { stack: state.codebase.stack, pm: state.codebase.pm, testCmd: state.codebase.testCmd, files: state.codebase.files.length });
      save();
    }
    if (!state.codebase.testCmd) log.event('warning', { msg: 'no test command detected; set FACTORY_TEST_COMMAND' });

    // 3. baseline: what already passes/fails BEFORE we touch anything
    if (!state.tests.baseline) {
      setStage('baseline');
      setNow('Running the existing tests');
      await resetDatabase();
      const base = await runTests();
      state.tests.baseline = base.parsed;
      state.tests.baselineExit = base.code;
      for (const name of ['typecheck', 'build']) {
        const r = await runCheck(name);
        if (r) state.baseChecks[name] = r.code;
      }
      gate('baseline', true, `exit ${base.code}: ${base.parsed.passed} passed, ${base.parsed.failed} failed; checks ${JSON.stringify(state.baseChecks)}`);
      save();
    }

    // 4. plan
    if (!state.tasks.length) {
      setStage('plan');
      setNow('Planning');
      const p = await plan({ llm, log, config, request: state.request, codebase: state.codebase });
      state.tasks = p.tasks;
      state.assumptions = p.assumptions;
      log.event('planned', { tasks: p.tasks.map((t) => t.title) });
      save();
      await askQuestions(p.questions);
    }

    // 5. build, verify, document, report done; then keep watching for new stories
    for (let cycle = 0; ; cycle++) {
      setStage('build');
      const stop = await buildLoop();
      await finish();
      if (stop || !remote || !config.github.watch || opts.noWatch) break;
      // hands-off watch mode: wait for a new GitHub issue, then do another cycle
      let found = 0;
      while (!found) {
        await sleep(config.github.pollMs);
        found = await pollIssues(true);
      }
      state.status = 'working';
      reporter.resume();
    }
  } catch (e) {
    state.outcome = 'failed';
    state.error = e.message;
    state.stage = 'done';
    state.status = 'blocked';
    setNow(`Stopped: ${e.message}`);
    save();
    log.event('run_crashed', { error: e.message });
    writeSummary();
    try {
      git(repo, 'reset', '-q');
      if (commitAll('factory: logs of a failed run')) pushIfRemote();
    } catch {}
    await reporter.done();
  } finally {
    reporter.stopTimer();
  }
  return { runDir, state };

  function writeSummary() {
    const t = state.tests;
    const lines = [
      `# Run ${state.runId}`,
      `Outcome: **${state.outcome}**   Branch: \`${state.branch}\``,
      `\n## Request\n${state.request}`,
      `\n## Assumptions\n${state.assumptions.map((a) => `- ${a}`).join('\n') || '- none'}`,
      `\n## Tasks\n${state.tasks.map((x) => `- [${x.status}] ${x.id} ${x.title}${x.reason ? ` (reason: ${x.reason.split('\n')[0]})` : ''}`).join('\n')}`,
      `\n## Tests\nbaseline ${t.baseline?.passed}/${t.baseline?.total} passing -> final ${t.current?.passed}/${t.current?.total} passing, ${t.written} new test(s)`,
      `\n## Usage\n${state.usage.calls} model calls, ${state.usage.totalTokens} tokens, cost ${state.usage.cost.toFixed(4)}, human interventions ${log.humanCount()}`,
      `\n## Commits\n${state.commits.map((c) => `- ${c.hash} ${c.title}`).join('\n') || '- none'}`,
      `\n## Gates\n${state.gates.map((g) => `- ${g.pass ? 'PASS' : 'FAIL'} ${g.gate} ${g.task} ${g.detail.split('\n')[0]}`).join('\n')}`,
    ];
    fs.writeFileSync(path.join(runDir, 'summary.md'), lines.join('\n'));
  }
}
