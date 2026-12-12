import { trunc } from './tools.js';

const TEST_RE = /(^|[\/._-])(tests?|spec|specs)([\/._-]|$)|\.(test|spec)\.|Tests?\.cs$|_test\.(go|py)$|^test_/i;
export const isTestFile = (f) => TEST_RE.test(f) || /[a-z]Tests?\//.test(f) || /Tests?\d*\.(cs|java|kt)$/.test(f);

// Pick the files an agent should see: ones the task names, ones whose path
// matches words in the task title, and a couple of tests for style. Capped.
export function relevantFiles(ws, files, task, { maxChars = 60000, extra = [], perFile = 20000 } = {}) {
  const picked = new Set();
  for (const f of [...(task.files || []), ...extra]) if (ws.read(f) !== null) picked.add(f);
  const words = (task.title + ' ' + (task.acceptance || []).join(' '))
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 3);
  for (const f of files) {
    if (picked.size >= 8) break;
    const lf = f.toLowerCase();
    if (words.some((w) => lf.includes(w))) picked.add(f);
  }
  for (const f of files.filter(isTestFile).slice(0, 2)) picked.add(f);
  for (const f of files) {
    if (picked.size >= 6) break;
    if (/(^|\/)(src|lib|app)\//.test(f)) picked.add(f);
  }
  const out = [];
  let used = 0;
  for (const f of picked) {
    const c = ws.read(f);
    if (c === null) continue;
    const t = trunc(c, perFile);
    if (used + t.length > maxChars) break;
    used += t.length;
    out.push({ path: f, content: t, truncated: t.length < c.length });
  }
  return out;
}

import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';

// Give the coder/tester the relevant slice of the standards up front (cheaper than
// failing the standards gate): Sunset rules for UI repos.
// FACTORY_UI_KIT=none: new code must not use the Sunset UI package (the owner's decision). The app's existing wrapper
// components stay usable; only direct imports from the package in new or changed code are forbidden.
export function noSunset() {
  return /^(none|off|plain|no)$/i.test(process.env.FACTORY_UI_KIT || '');
}
export const NO_SUNSET_RULE =
  'NO SUNSET UI: do not import anything from the Sunset UI package (sunset-ui) in new or changed code, and do not add new dependencies on it. Build new UI with plain React elements, semantic HTML and the project\'s own existing components and styles. Give every interactive element an accessible name.';

// README.md plus every markdown file under docs/ (the project's own description of its business rules and API).
// The agents are told to treat it as authoritative, so they stop guessing what the docs already say.
export function projectDocs(repo, max = 28000) {
  const out = [];
  const add = (rel) => {
    try {
      const t = fs.readFileSync(path.join(repo, rel), 'utf8').trim();
      if (t) out.push(`### ${rel}\n${t}`);
    } catch {}
  };
  add('README.md');
  const walk = (dir, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(path.join(repo, dir), { withFileTypes: true }); } catch { return; }
    for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.posix.join(dir, e.name);
      if (e.isDirectory() && depth < 2 && !/^(node_modules|\.git)$/.test(e.name)) walk(rel, depth + 1);
      else if (e.isFile() && /\.md$/i.test(e.name)) add(rel);
    }
  };
  walk('docs', 0);
  let text = out.join('\n\n');
  if (text.length > max) text = text.slice(0, max) + '\n...[docs truncated]';
  return text;
}

export function standardsBrief(codebase, text = '', checklistFile) {
  if (noSunset()) return NO_SUNSET_RULE;
  let md = '';
  try {
    md = fs.readFileSync(checklistFile || path.join(ROOT, 'standards', 'checklist.md'), 'utf8');
  } catch {
    return '';
  }
  const sections = md.split(/^## /m).slice(1).map((s) => '## ' + s.trim());
  const pick = [];
  const fw = codebase.frameworks || [];
  if (fw.includes('sunset-ui') || /sunset/i.test(text)) pick.push(...sections.filter((s) => /Sunset/.test(s.split('\n')[0])));
  const own = pick.length ? pick.join('\n\n').slice(0, 4000) : '';
  const pkgRules = fw.includes('sunset-ui') && codebase.sunsetRules ? `\n\nRULES SHIPPED WITH THE UI PACKAGE (authoritative):\n${codebase.sunsetRules.slice(0, 6000)}` : '';
  return (own + pkgRules).trim();
}

// The UI package ships its own rules for coding agents (agents/llms.txt). Read them from
// node_modules so the factory follows the real rules, not our paraphrase.
export function sunsetAgentRules(repo) {
  const roots = [repo];
  for (const group of ['apps', 'packages']) {
    try {
      for (const d of fs.readdirSync(path.join(repo, group))) roots.push(path.join(repo, group, d));
    } catch {}
  }
  for (const r of roots) {
    const nm = path.join(r, 'node_modules');
    let scopes = [];
    try {
      scopes = fs.readdirSync(nm);
    } catch {
      continue;
    }
    const cands = scopes.flatMap((s) => (s.startsWith('@') ? fs.readdirSync(path.join(nm, s)).map((p) => path.join(nm, s, p)) : [path.join(nm, s)]));
    for (const pkgDir of cands.filter((p) => /sunset-ui$/.test(p))) {
      for (const f of ['agents/llms.txt', 'llms.txt']) {
        try {
          return fs.readFileSync(path.join(pkgDir, f), 'utf8');
        } catch {}
      }
    }
  }
  return '';
}

export function stackHints(codebase) {
  const fw = codebase.frameworks || [];
  const h = [];
  if (codebase.stack === 'node') h.push('Do NOT add new dependencies (they will not be installed); use only what package.json already lists.');
  if (fw.includes('typescript')) h.push('TypeScript: code must pass the type check; avoid `any`; keep types exported where tests import them.');
  if (fw.includes('fastify')) h.push('API: Fastify routes; validate input with Zod when the repo does; return proper HTTP status codes.');
  if (fw.includes('drizzle-orm')) h.push('Database: Drizzle ORM. A schema change needs a migration the way the repo already does it.');
  if (codebase.pm === 'pnpm') h.push('pnpm workspace: edit only inside the existing apps/packages; do not touch lockfiles.');
  if (fw.includes('react')) h.push('React: function components + hooks; keep components small; keep existing file extension (.jsx/.tsx) and import style.');
  if (fw.includes('vitest')) h.push('Test runner: Vitest (import { describe, it, expect } from "vitest"). Use @testing-library/react if listed.');
  else if (fw.includes('jest') || fw.includes('react-scripts')) h.push('Test runner: Jest. Use @testing-library/react if listed.');
  return h.join('\n');
}

export const renderFiles = (list) =>
  list.length ? list.map((f) => `--- FILE: ${f.path}\n${f.content}\n--- END FILE`).join('\n') : '(none)';

export function validateFiles(o) {
  if (!o || !Array.isArray(o.files)) return 'must be {"files":[{"path":"...","content":"..."}],"notes":"..."}';
  if (o.files.length > 12) return 'too many files (max 12)';
  for (const f of o.files) {
    if (typeof f.path !== 'string' || !f.path) return 'every file needs a string "path"';
    if (typeof f.content !== 'string') return `file ${f.path} needs a string "content" with the FULL file text`;
  }
  return null;
}
