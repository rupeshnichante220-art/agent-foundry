#!/usr/bin/env node
// Pre-push safety scan: committed secrets and frontier-model usage.
// A line may opt out with the marker  scan-allow  (used only by the guard code itself).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../src/config.js';

// The public hand-in may not contain the organiser's name in any form (files, commit messages, author emails).
// The word is assembled from parts so this file does not contain it itself.
const BRAND = new RegExp(['cod', 'itas'].join(''), 'i');
const noHistory = process.argv.includes('--no-history');
const positional = process.argv.slice(2).find((a) => !a.startsWith('--'));
const root = positional ? path.resolve(positional) : ROOT;
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key id'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'GitHub token'],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/, 'API secret key'],
  [/(api[_-]?key|secret|passw(or)?d|token)\s*[:=]\s*['"][^'"\s]{12,}['"]/i, 'hard-coded credential'],
  [/api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com/, 'frontier provider URL'],
  [/from ['"]@anthropic-ai|require\(['"]@anthropic-ai|import anthropic|from anthropic import|import openai|from openai import|from ['"]openai['"]/, 'frontier SDK import'],
];

// files that must contain the patterns on purpose (the scanner itself and the tests that prove it works)
const EXCLUDE = new Set(['bin/scan.js', 'test/unit/core.test.js', 'test/drills.js', 'test/mock-llm.js']);
const tracked = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' });
const files = tracked.status === 0 ? tracked.stdout.split('\n').filter(Boolean) : [];
const findings = [];
for (const f of files) {
  if (EXCLUDE.has(f)) continue;
  if (/\.(png|jpe?g|gif|ico|pdf|zip)$/i.test(f)) continue;
  let text;
  try {
    text = fs.readFileSync(path.join(root, f), 'utf8');
  } catch {
    continue;
  }
  text.split('\n').forEach((line, i) => {
    if (BRAND.test(line)) findings.push(`${f}:${i + 1}  organiser branding`);
    if (line.includes('scan-allow')) return;
    for (const [re, what] of RULES) if (re.test(line)) findings.push(`${f}:${i + 1}  ${what}`);
  });
}
for (const f of files) if (BRAND.test(f)) findings.push(`${f}  organiser branding in a file name`);
for (const f of files) if (/(^|\/)\.env(\.|$)/.test(f)) findings.push(`${f}  .env file is tracked`);
if (!noHistory) {
  const hist = spawnSync('git', ['log', '--all', '--format=%an <%ae>%n%cn <%ce>%n%B'], { cwd: root, encoding: 'utf8' });
  if (hist.status === 0 && BRAND.test(hist.stdout)) findings.push('git history  organiser branding in a commit message, author or email');
}

if (findings.length) {
  console.log(`SCAN FAILED - ${findings.length} finding(s):\n` + findings.join('\n'));
  process.exit(1);
}
console.log(`scan clean: ${files.length} tracked files, no secrets, no frontier-model usage`);
