import fs from 'node:fs';
import path from 'node:path';
import { detectStack, listFiles, trunc } from '../tools.js';
import { FatalError } from '../llm.js';
import { isTestFile, sunsetAgentRules, projectDocs } from '../context.js';

// Agent 1 - EXPLORER. Understands the codebase BEFORE anything is planned.
// Deterministic facts (stack, test command, files) + a short model summary.
// Handoff -> { stack, testCmd, setupCmd, files, summary, conventions, testSample }
export async function explore({ repo, config, llm, log }) {
  const det = detectStack(repo);
  const testCmd = config.testCommand || det.testCmd;
  const files = listFiles(repo);
  const read = (f, n) => {
    try {
      return trunc(fs.readFileSync(path.join(repo, f), 'utf8'), n);
    } catch {
      return '';
    }
  };
  const readme = files.find((f) => /^readme(\.md|\.txt)?$/i.test(f));
  const manifest = files.find((f) => /^(package\.json|pyproject\.toml|pom\.xml|go\.mod|Cargo\.toml)$/.test(f) || /\.csproj$/.test(f));
  const testSample = files.find(isTestFile) || null;

  let summary = `Stack: ${det.stack}${det.frameworks?.length ? ' (' + det.frameworks.join(', ') + ')' : ''}. ${files.length} tracked files. Test command: ${testCmd || '(none detected)'}.`;
  let conventions = [];
  try {
    const r = await llm.json({
      role: 'explorer',
      cheap: true,
      system:
        'You summarise a codebase for other engineers. Reply with ONLY JSON: {"summary":"<=150 words: purpose, layout, where source and tests live","conventions":["short rule observed in the code", "..."]}',
      user: `FILES (first 150):\n${files.slice(0, 150).join('\n')}\n\nREADME:\n${readme ? read(readme, 2500) : '(none)'}\n\nMANIFEST ${manifest || ''}:\n${manifest ? read(manifest, 1500) : '(none)'}\n\nSAMPLE TEST ${testSample || ''}:\n${testSample ? read(testSample, 1500) : '(none)'}`,
      validate: (o) => (typeof o?.summary === 'string' ? null : '"summary" must be a string'),
    });
    summary = `${summary} ${r.summary}`;
    conventions = Array.isArray(r.conventions) ? r.conventions.slice(0, 8).map(String) : [];
  } catch (e) {
    if (e instanceof FatalError) throw e;
    log.event('explorer_llm_fallback', { error: e.message });
  }
  return { stack: det.stack, pm: det.pm || '', frameworks: det.frameworks || [], checks: det.checks || {}, envCmds: det.envCmds || [], dbCmds: det.dbCmds || [], web: det.web || { startCmd: '' }, sunsetRules: (det.frameworks || []).includes('sunset-ui') ? sunsetAgentRules(repo) : '', testCmd, setupCmd: det.setupCmd, files, summary, conventions, testSample, docs: projectDocs(repo) };
}
