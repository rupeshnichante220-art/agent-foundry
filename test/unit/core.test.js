import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTests, Workspace } from '../../src/tools.js';
import { extractJson, assertAllowed, GuardError } from '../../src/llm.js';
import { deterministicChecks } from '../../src/agents/standards.js';
import { isTestFile } from '../../src/context.js';

test('parseTests: node runner (tap + spec)', () => {
  assert.deepEqual(parseTests('# pass 5\n# fail 1\n'), { passed: 5, failed: 1, total: 6, parsed: true });
  assert.deepEqual(parseTests('ℹ pass 3\nℹ fail 0\n'), { passed: 3, failed: 0, total: 3, parsed: true });
});
test('parseTests: dotnet, jest, pytest, go', () => {
  assert.equal(parseTests('Passed!  - Failed:     0, Passed:     4, Skipped:     0, Total:     4').passed, 4);
  assert.equal(parseTests('Failed!  - Failed:     2, Passed:     4').failed, 2);
  assert.equal(parseTests('Tests:       1 failed, 7 passed, 8 total').passed, 7);
  assert.equal(parseTests('===== 3 passed, 1 failed in 0.2s =====').failed, 1);
  assert.equal(parseTests('--- PASS: A\n--- PASS: B\n--- FAIL: C').passed, 2);
});
test('parseTests: unknown output falls back to exit code', () => {
  assert.equal(parseTests('who knows', 0).failed, 0);
  assert.equal(parseTests('who knows', 1).failed, 1);
});
test('extractJson tolerates fences, prose and trailing commas', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! {"a":[1,2,],} thanks'), { a: [1, 2] });
  assert.throws(() => extractJson('no json here'));
});
test('assertAllowed blocks frontier hosts/models, allows open ones', () => {
  assert.throws(() => assertAllowed('https://api.anthropic.com/v1', 'x'), GuardError);
  assert.throws(() => assertAllowed('http://localhost:1/v1', 'claude-3-opus'), GuardError);
  assert.throws(() => assertAllowed('http://localhost:1/v1', 'gpt-4o'), GuardError);
  assert.throws(() => assertAllowed('http://localhost:1/v1', 'CHANGE_ME'), GuardError);
  assert.doesNotThrow(() => assertAllowed('http://localhost:1/v1', 'qwen2.5-coder-32b'));
  assert.doesNotThrow(() => assertAllowed('http://localhost:1/v1', 'gpt-oss-120b'));
  assert.doesNotThrow(() => assertAllowed('http://localhost:1/v1', 'gemma-3-27b'));
});
test('Workspace refuses paths outside the repo and .git', () => {
  const ws = new Workspace(process.cwd());
  for (const bad of ['../x', '..\\x', '/etc/passwd', '.git/config', '', 'a/../../x']) assert.throws(() => ws.safe(bad), /unsafe|empty/, bad);
  assert.doesNotThrow(() => ws.safe('src/ok.js'));
});
test('standards: deterministic checks catch secrets and frontier calls only in added lines', () => {
  const bad = '+++ b/x.js\n+const k = "sk-abcdefghijklmnopqrstuvwxyz123456";\n+fetch("https://api.openai.com/v1")\n';
  assert.equal(deterministicChecks(bad).length, 2);
  assert.equal(deterministicChecks('-const k = "sk-abcdefghijklmnopqrstuvwxyz123456";\n+const ok = 1;\n').length, 0);
});
test('isTestFile recognises common conventions', () => {
  for (const f of ['test/a.js', 'src/a.test.ts', 'tests/test_x.py', 'CalcTests/UnitTest1.cs', 'pkg/x_test.go', 'a.spec.js']) assert.ok(isTestFile(f), f);
  for (const f of ['src/main.js', 'README.md']) assert.ok(!isTestFile(f), f);
});

// ---- Node + React additions
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectStack } from '../../src/tools.js';
import { sunsetChecks } from '../../src/agents/standards.js';

test('parseTests: vitest, jest-with-skipped, and chained runs are summed', () => {
  assert.deepEqual(parseTests(' Test Files  1 passed (1)\n      Tests  1 failed | 2 passed (3)'), { passed: 2, failed: 1, total: 3, parsed: true });
  assert.equal(parseTests('Tests:       1 failed, 1 skipped, 7 passed, 9 total').passed, 7);
  assert.deepEqual(parseTests('# pass 2\n# fail 0\n...\n# pass 3\n# fail 1'), { passed: 5, failed: 1, total: 6, parsed: true });
});

function tmpRepo(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fac-'));
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    fs.writeFileSync(path.join(d, f), typeof c === 'string' ? c : JSON.stringify(c));
  }
  return d;
}

test('detectStack: split React client + Node server runs both test suites', () => {
  const d = tmpRepo({
    'client/package.json': { scripts: { test: 'vitest run' }, dependencies: { react: '19.0.0', '@acme/sunset-ui': '0.14.1' }, devDependencies: { vitest: '3' } },
    'server/package.json': { scripts: { test: 'jest' }, dependencies: { express: '5' } },
  });
  const s = detectStack(d);
  assert.equal(s.stack, 'node');
  assert.ok(s.testCmd.includes('--prefix "client" test') && s.testCmd.includes('--prefix "server" test'), s.testCmd);
  assert.ok(s.setupCmd.includes('--prefix "client" install') && s.setupCmd.includes('--prefix "server" install'), s.setupCmd);
  for (const f of ['react', 'vitest', 'express', 'sunset-ui']) assert.ok(s.frameworks.includes(f), f);
});
test('detectStack: root test script wins; no test script falls back to node --test', () => {
  assert.equal(detectStack(tmpRepo({ 'package.json': { scripts: { test: 'vitest run' } } })).testCmd, 'npm test');
  assert.equal(detectStack(tmpRepo({ 'package.json': { scripts: {} } })).testCmd, 'node --test');
});

const fileDiff = (p, lines) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -0,0 +1 @@\n${lines.map((l) => '+' + l).join('\n')}\n`;
test('sunsetChecks: flags className/style on Sunset components, raw colours, other kits, token overrides', () => {
  const src = 'import { Button, Card } from "@acme/sunset-ui"\nexport const A = () => <Button className="mt-2">Go</Button>\n';
  const d1 = fileDiff('src/A.tsx', src.split('\n').filter(Boolean));
  assert.ok(sunsetChecks(d1, () => src).some((x) => x.rule === 'sunset/no-seal-bypass'));
  assert.ok(sunsetChecks(fileDiff('src/B.tsx', ['const c = "#ff0000"']), () => '').some((x) => x.rule === 'sunset/no-raw-color'));
  assert.ok(sunsetChecks(fileDiff('src/C.tsx', ['import { Box } from "@mui/material"']), () => '').some((x) => x.rule === 'sunset/no-foreign-ui-imports'));
  assert.ok(sunsetChecks(fileDiff('src/x.css', ['  --sunset-primary: red;']), () => '').some((x) => x.rule === 'sunset/no-token-override'));
  assert.ok(sunsetChecks(fileDiff('src/D.tsx', ['<div className="w-[13px]">x</div>']), () => '').some((x) => x.rule === 'sunset/no-arbitrary-values'));
});
test('sunsetChecks: clean Sunset code, wrapper-div styling and href anchors pass', () => {
  const src = 'import { Button } from "@acme/sunset-ui"\nexport const A = () => <div className="mt-4"><Button>Save</Button></div>\n';
  assert.deepEqual(sunsetChecks(fileDiff('src/A.tsx', src.split('\n').filter(Boolean)), () => src), []);
  assert.deepEqual(sunsetChecks(fileDiff('src/L.tsx', ['<a href="#section">x</a>']), () => ''), []);
});
test('standards: npm auth token in .npmrc is a violation, env placeholder is not', () => {
  assert.equal(deterministicChecks('+//registry.example.com/:_authToken=abc123def456\n').length, 1);
  assert.equal(deterministicChecks('+//registry.example.com/:_authToken=${NPM_TOKEN}\n').length, 0);
  assert.equal(deterministicChecks('+@acme:registry=https://registry.example.com/\n').length, 0);
});

// ---- pnpm workspace, database, browser tests, package-shipped UI rules
import { sunsetAgentRules } from '../../src/context.js';

test('detectStack: pnpm workspace with root scripts, compose file and db reset', () => {
  const d = tmpRepo({
    'package.json': { scripts: { test: 'vitest run', typecheck: 'tsc -b', build: 'vite build', 'db:reset': 'tsx reset.ts' }, devDependencies: { '@playwright/test': '1', typescript: '5' } },
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'compose.yaml': 'services: {}\n',
  });
  const s = detectStack(d);
  assert.equal(s.pm, 'pnpm');
  assert.equal(s.testCmd, 'pnpm test');
  assert.equal(s.setupCmd, 'pnpm install --frozen-lockfile');
  assert.equal(s.checks.typecheck, 'pnpm run typecheck');
  assert.equal(s.checks.build, 'pnpm run build');
  assert.equal(s.checks.e2e, 'pnpm exec playwright test');
  assert.deepEqual(s.envCmds, ['docker compose up -d --wait']);
  assert.deepEqual(s.dbCmds, ['pnpm run db:reset']);
});
test('detectStack: pnpm workspace whose scripts live in the packages', () => {
  const d = tmpRepo({
    'package.json': { name: 'root' },
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    'apps/api/package.json': { scripts: { test: 'vitest run', typecheck: 'tsc', build: 'tsc', 'db:migrate': 'x', 'db:seed': 'y' }, dependencies: { fastify: '5', 'drizzle-orm': '1' } },
    'apps/web/package.json': { scripts: { test: 'vitest run', build: 'vite build' }, dependencies: { react: '19' } },
  });
  const s = detectStack(d);
  assert.equal(s.testCmd, 'pnpm -r --if-present test');
  assert.equal(s.checks.typecheck, 'pnpm -r --if-present run typecheck');
  assert.equal(s.checks.build, 'pnpm -r --if-present run build');
  assert.deepEqual(s.dbCmds, ['pnpm -r --if-present run db:migrate', 'pnpm -r --if-present run db:seed']);
  for (const f of ['fastify', 'drizzle-orm', 'react']) assert.ok(s.frameworks.includes(f), f);
});
test('sunsetAgentRules reads the rules shipped inside the UI package', () => {
  const d = tmpRepo({ 'node_modules/@acme/sunset-ui/agents/llms.txt': 'RULE: no className', 'package.json': {} });
  assert.match(sunsetAgentRules(d), /no className/);
  assert.equal(sunsetAgentRules(tmpRepo({ 'package.json': {} })), '');
});

import { isFiller } from '../../src/agents/planner.js';
test('planner filler: padding tasks are recognised, real work is not', () => {
  for (const f of ['Run npm test to verify all tests pass', 'Add unit tests for slugify in test/strings.test.js', 'Update README.md to document the new function', 'Verify the build passes'])
    assert.ok(isFiller(f), f);
  for (const r of ['Implement slugify function in src/strings.js', 'Add POST /orders endpoint', 'Build the orders page', 'Add test runner configuration for the web app'])
    assert.ok(!isFiller(r), r);
});

// ---- search/replace edits
import { resolveChanges, applyEdit } from '../../src/edits.js';
const fakeWs = (files) => ({ read: (p) => (p in files ? files[p] : null) });
test('edits: a unique search is replaced and untouched code is preserved', () => {
  const ws = fakeWs({ 'a.js': 'one\ntwo\nthree\n' });
  const r = resolveChanges(ws, { edits: [{ path: 'a.js', search: 'two\n', replace: 'two\n2.5\n' }] });
  assert.equal(r.files[0].content, 'one\ntwo\n2.5\nthree\n');
});
test('edits: not found, ambiguous, missing file and no-op are all rejected with a fixable message', () => {
  const ws = fakeWs({ 'a.js': 'x\nx\ny\n' });
  assert.match(resolveChanges(ws, { edits: [{ path: 'a.js', search: 'nope', replace: 'z' }] }).error, /not found/);
  assert.match(resolveChanges(ws, { edits: [{ path: 'a.js', search: 'x', replace: 'z' }] }).error, /matches 2 places/);
  assert.match(resolveChanges(ws, { edits: [{ path: 'b.js', search: 'x', replace: 'z' }] }).error, /does not exist/);
  assert.match(resolveChanges(ws, { edits: [{ path: 'a.js', search: 'y', replace: 'y' }] }).error, /changes nothing/);
  assert.match(resolveChanges(ws, { edits: [{ path: 'a.js', search: '', replace: 'y' }] }).error, /non-empty/);
});
test('edits: several edits apply in order; new files and edits mix', () => {
  const ws = fakeWs({ 'a.js': 'A\nB\n' });
  const r = resolveChanges(ws, { files: [{ path: 'n.js', content: 'new' }], edits: [{ path: 'a.js', search: 'A', replace: 'A1' }, { path: 'a.js', search: 'A1\nB', replace: 'A1\nB1' }] });
  assert.deepEqual(r.files.map((f) => f.path).sort(), ['a.js', 'n.js']);
  assert.equal(r.files.find((f) => f.path === 'a.js').content, 'A1\nB1\n');
});
test('edits: CRLF files are edited with LF quotes, and line endings are kept', () => {
  const r = applyEdit('a\r\nb\r\nc\r\n', { search: 'b\nc', replace: 'b\nX\nc' });
  assert.equal(r.content, 'a\r\nb\r\nX\r\nc\r\n');
});
test('edits: a large file the model saw only partly cannot be rewritten whole', () => {
  const ws = fakeWs({ 'big.js': 'x'.repeat(10) });
  const r = resolveChanges(ws, { files: [{ path: 'big.js', content: 'short' }] }, { truncated: new Set(['big.js']) });
  assert.match(r.error, /only saw partly/);
  assert.ok(resolveChanges(ws, { files: [{ path: 'new.js', content: 's' }] }, { truncated: new Set(['big.js']) }).files);
});

test('reporter: a lost pipeline message is resent before anything else, and done is not lost', async () => {
  const http = await import('node:http');
  const os = await import('node:os');
  const fsx = await import('node:fs');
  const pathx = await import('node:path');
  const { Reporter } = await import('../../src/report.js');
  const seen = [];
  let pipelineAttempts = 0;
  let hasStages = false;
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      const m = JSON.parse(b);
      seen.push(m.type);
      if (m.type === 'pipeline') {
        pipelineAttempts++;
        if (pipelineAttempts === 1) return res.writeHead(503).end('busy'); // first one is lost
        hasStages = true;
        return res.writeHead(202).end('{}');
      }
      if (!hasStages) return res.writeHead(400).end('{"error":"invalid event","problems":["send your stages first (type \\"pipeline\\")"]}');
      res.writeHead(202).end('{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const dir = fsx.mkdtempSync(pathx.join(os.tmpdir(), 'rep-'));
  const log = { event() {}, humanCount: () => 0 };
  const state = { stage: 'setup', tasks: [], usage: { calls: 0, byModel: {} }, startedAt: new Date().toISOString(), commits: [] };
  const rep = new Reporter({ config: { report: { url: `http://127.0.0.1:${srv.address().port}`, intervalMs: 60000, timeoutMs: 2000 } }, state, log, runDir: dir });
  await rep.start();
  state.outcome = 'success';
  const ok = await rep.done();
  rep.stopTimer();
  srv.close();
  assert.equal(ok, true, 'done was accepted');
  assert.equal(pipelineAttempts, 2, 'pipeline was sent again after the first one failed');
  assert.equal(seen[seen.length - 1], 'done');
});

test('FACTORY_UI_KIT=none rejects new Sunset UI imports and leaves other code alone', async () => {
  const { deterministicChecks } = await import('../../src/agents/standards.js');
  const bad = "+++ b/a.tsx\n+import { Button } from '@coditas-ai/sunset-ui';\n";
  const ok = "+++ b/a.tsx\n+import { useState } from 'react';\n+import { DataTable } from '../components/DataTable';\n";
  assert.equal(deterministicChecks(bad).length, 0, 'allowed by default');
  assert.equal(deterministicChecks(bad, { noSunset: true })[0].rule, 'ui/no-sunset-ui');
  assert.equal(deterministicChecks(ok, { noSunset: true }).length, 0);
});

test('failureDigest keeps the lines that explain a failure and drops the noise', async () => {
  const { failureDigest } = await import('../../src/tools.js');
  const noise = Array.from({ length: 80 }, (_, i) => `apps/api test:   seeded row ${i}`).join('\n');
  const out = `${noise}\napps/api test:  FAIL  test/a.test.ts > plan > works\napps/api test: AssertionError: expected 500 to be 200 // Object.is equality\napps/api test:  ❯ test/a.test.ts:153:28\n${noise}\n ELIFECYCLE  Test failed.`;
  const d = failureDigest(out, 2000);
  assert.match(d, /expected 500 to be 200/);
  assert.match(d, /test\/a\.test\.ts:153:28/);
  assert.ok(d.length < 1500, 'noise removed');
});
