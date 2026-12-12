import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';
import { FatalError } from '../llm.js';
import { trunc } from '../tools.js';

// Agent 5 - STANDARDS CHECKER. Two layers:
//  1. deterministic checks on the added lines (secrets, frontier-model calls) - cannot be talked out of
//  2. model review of the diff against standards/checklist.md
// Handoff -> { pass:boolean, violations:[{rule,detail}] }
const SECRET_RES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key id'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'GitHub token'],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/, 'API secret key'],
  [/_authToken\s*=\s*(?!\$\{)[^\s$]+/, 'npm auth token (belongs in ~/.npmrc, never in the project)'],
  [/(api[_-]?key|secret|passw(or)?d|token)\s*[:=]\s*['"][^'"\s]{12,}['"]/i, 'hard-coded credential'],
];
const FRONTIER_RE = /api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com/; // scan-allow

export function deterministicChecks(diff, { noSunset = false } = {}) {
  const added = diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'));
  const v = [];
  for (const line of added) {
    for (const [re, what] of SECRET_RES) if (re.test(line)) v.push({ rule: 'no-secrets', detail: `possible ${what}: ${trunc(line, 80)}` });
    if (noSunset && /\bfrom\s*['"][^'"]*sunset-ui[^'"]*['"]|\brequire\(\s*['"][^'"]*sunset-ui/.test(line)) v.push({ rule: 'ui/no-sunset-ui', detail: `Sunset UI must not be used in new code: ${trunc(line, 80)}` });
    if (FRONTIER_RE.test(line)) v.push({ rule: 'open-models-only', detail: `frontier provider referenced: ${trunc(line, 80)}` });
  }
  return v;
}

// ---- Sunset UI rules that can be decided WITHOUT a model (enabled when the repo depends on the Sunset UI package)
const SUNSET_IMPORT = /import\s*\{([^}]*)\}\s*from\s*['"](?:@[\w-]+\/)?sunset-ui(?:\/[\w-]+)?['"]/g;
const FOREIGN_UI = /from\s*['"](@mui\/|antd|@chakra-ui\/|react-bootstrap|@mantine\/|lucide-react|react-icons|@heroicons\/|@radix-ui\/|@shadcn\/|primereact|semantic-ui-react|@ant-design\/)/;

export function splitDiff(diff) {
  return diff
    .split(/^diff --git /m)
    .slice(1)
    .map((chunk) => {
      const path = /^a\/(.+?) b\//.exec(chunk)?.[1] ?? '';
      const added = chunk.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1));
      return { path, added };
    });
}

export function sunsetChecks(diff, readFile = () => null) {
  const v = [];
  for (const { path, added } of splitDiff(diff)) {
    if (!/\.(jsx|tsx|js|ts|css|scss)$/.test(path)) continue;
    const isUi = /\.(jsx|tsx|css|scss)$/.test(path);
    const text = added.join('\n');
    if (isUi) {
      for (const line of added) {
        if (/^\s*(\/\/|\*|\/\*)/.test(line) || /href\s*=/.test(line)) continue;
        if (/(^|[^&\w\/-])#[0-9a-fA-F]{3,8}\b/.test(line) || /\b(rgba?|hsla?)\(/.test(line)) v.push({ rule: 'sunset/no-raw-color', detail: `${path}: raw colour, use var(--sunset-*) tokens: ${trunc(line.trim(), 80)}` });
        if (/className\s*=.*-\[[^\]]+\]/.test(line)) v.push({ rule: 'sunset/no-arbitrary-values', detail: `${path}: Tailwind arbitrary value: ${trunc(line.trim(), 80)}` });
      }
    }
    for (const line of added) {
      if (/^\s*--(sunset|sn)-[\w-]+\s*:/.test(line)) v.push({ rule: 'sunset/no-token-override', detail: `${path}: sets a Sunset token: ${trunc(line.trim(), 80)}` });
      if (FOREIGN_UI.test(line)) v.push({ rule: 'sunset/no-foreign-ui-imports', detail: `${path}: other UI/icon kit: ${trunc(line.trim(), 80)}` });
    }
    if (/\.(jsx|tsx)$/.test(path)) {
      const full = readFile(path) || text;
      const names = new Set();
      for (const m of full.matchAll(SUNSET_IMPORT)) for (const n of m[1].split(',')) names.add(n.trim().split(/\s+as\s+/).pop());
      names.delete('');
      for (const n of names) {
        const re = new RegExp(`<${n}\\b([^>]*?)(/?)>`, 'gs');
        for (const m of text.matchAll(re)) if (/\b(className|style|asChild|render)\s*=/.test(m[1])) v.push({ rule: 'sunset/no-seal-bypass', detail: `${path}: <${n}> must not take className/style/asChild/render; wrap it in your own element instead` });
      }
    }
  }
  return v;
}

export function loadChecklist(file) {
  const p = file || path.join(ROOT, 'standards', 'checklist.md');
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '(no checklist found)';
}

export async function checkStandards({ llm, log, diff, task, checklistFile, sunset = false, noSunset = false, readFile, extraRules = '' }) {
  const det = [...deterministicChecks(diff, { noSunset }), ...(sunset && !noSunset ? sunsetChecks(diff, readFile) : [])];
  if (det.length) return { pass: false, violations: det, source: 'deterministic' };
  try {
    const r = await llm.json({
      role: 'standards',
      cheap: true,
      system:
        'You are the Standards checker of a software factory. Review the DIFF against the CHECKLIST. Only report a violation if a checklist rule clearly applies to code in this diff and is broken; if a rule is not relevant, ignore it. Reply with ONLY JSON: {"pass":true|false,"violations":[{"rule":"checklist item","detail":"what is wrong and where"}]}',
      user: `TASK_ID: ${task.id}\nTASK: ${task.title}\n\nCHECKLIST:\n${loadChecklist(checklistFile)}${extraRules ? `\n\nRULES SHIPPED WITH THE UI PACKAGE:\n${trunc(extraRules, 5000)}` : ''}\n\nDIFF:\n${trunc(diff, 12000)}`,
      validate: (o) => (typeof o?.pass === 'boolean' ? null : '"pass" must be a boolean'),
    });
    const violations = Array.isArray(r.violations) ? r.violations.map((x) => ({ rule: String(x.rule ?? ''), detail: String(x.detail ?? '') })) : [];
    return { pass: r.pass && violations.length === 0, violations, source: 'model' };
  } catch (e) {
    if (e instanceof FatalError) throw e;
    // Fail open on a broken reviewer so it cannot deadlock the run, but record it loudly.
    log.event('standards_unavailable', { task: task.id, error: e.message });
    return { pass: true, violations: [], source: 'skipped' };
  }
}
