import { trunc } from './tools.js';
import { FatalError } from './llm.js';

// Deliverable documents. FACTORY.md is generated deterministically from the run state
// (it must be honest, so no model writes it); the README section is model-written with a
// template fallback.

export async function readmeSection({ llm, log, state, tasks, diffStat }) {
  const list = tasks.map((t) => `- ${t.title}`).join('\n');
  const fallback = `## ${new Date().toISOString().slice(0, 10)}: ${trunc(state.request.split('\n')[0], 80)}\n\nAdded by the software factory:\n\n${list}\n`;
  try {
    const r = await llm.json({
      role: 'docs',
      cheap: true,
      system:
        'You write a short README update for a code change. Reply with ONLY JSON: {"section":"markdown, starting with a ## heading, <=150 words: what was added, how to use it, any new endpoint/route/command"}',
      user: `REQUEST: ${state.request}\nTASKS DONE:\n${list}\nFILES CHANGED:\n${trunc(diffStat, 1500)}`,
      validate: (o) => (typeof o?.section === 'string' && o.section.trim().startsWith('#') ? null : '"section" must be markdown starting with a # heading'),
    });
    return r.section.trim() + '\n';
  } catch (e) {
    if (e instanceof FatalError) throw e;
    log.event('docs_fallback', { error: e.message });
    return fallback;
  }
}

export function factoryMd({ state, config, log, humanNotes }) {
  const done = state.tasks.filter((t) => t.status === 'done');
  const blocked = state.tasks.filter((t) => t.status === 'blocked' || t.status === 'skipped');
  const gates = state.gates;
  const failedGates = gates.filter((g) => !g.pass);
  const byKind = (k) => gates.filter((g) => g.gate === k);
  const rate = (k) => {
    const g = byKind(k);
    return g.length ? `${g.filter((x) => x.pass).length}/${g.length} passed` : 'not run';
  };
  const t = state.tests;
  const models = Object.entries(state.usage.byModel || {}).map(([m, v]) => `${m}: ${v.input} in / ${v.output} out`).join('; ') || 'none';
  return `# FACTORY.md

Outcome of the last run: **${state.outcome}**. Run id \`${state.runId}\`. Logs and every prompt are in \`factory-logs/\`.

## How this factory works
One orchestrator drives seven agents, each with one job and a structured hand-off:
1. **Setup**: install dependencies, start the database, reset sample data.
2. **Explorer**: reads the repo (stack, test/type-check/build commands, layout) before anything is planned.
3. **Planner**: turns the request into small tasks with acceptance criteria, and lists questions and assumptions.
4. **Coder**: implements one task: new files whole, existing files by small search/replace edits (faster, and it cannot drop code it did not see).
5. **Tester**: writes tests in the project's own framework.
6. **Standards checker + Reviewer**: two independent checks of the diff (rules, then correctness against the acceptance criteria).
7. **Browser Tester**: starts the app, opens it in a real browser, plans and runs click-through steps from the live page, and keeps screenshots in \`factory-logs/screenshots/\`.
Each task is committed and pushed only after the gates below pass. New GitHub issues are read as new stories and re-planned into the task list.
Only the factory commits, under its own git identity (\`${config.gitIdentity.name}\`).

## How it tested its own work
- Existing tests were run first as a baseline: ${t.baseline ? `${t.baseline.passed} passing, ${t.baseline.failed} failing` : 'n/a'}.
- Final run: ${t.current ? `${t.current.passed} passing, ${t.current.failed} failing` : 'n/a'}; ${t.written} new test(s) written by the Tester.
- Gates per task: tests ${rate('tests')}, type check ${rate('typecheck')}, standards ${rate('standards')}, review ${rate('review')}.
- Final verification (fresh database reset, tests, type check, build): ${rate('verify')}.
- Browser check of the running app: ${(() => { const g = gates.filter((x) => x.gate === 'browser'); return g.length ? g.map((x) => (x.pass ? 'passed' : 'FAILED') + ' (' + x.detail.split(';')[0] + ')').join(', ') : 'not run'; })()}.
- Test verdicts come from running the real test command, never from a model's opinion.

## Decisions it made, and why
${state.assumptions.map((a) => `- Assumption: ${a}`).join('\n') || '- No assumptions recorded.'}
${(state.decisions || []).map((d) => `- Question: "${d.question}" -> ${d.by === 'human' ? 'answered by a person' : 'decided by the factory'}: ${d.answer}`).join('\n')}
${state.replans ? `- Re-planned ${state.replans} time(s) because new stories or change requests arrived.` : ''}
${done.map((t2) => `- Task ${t2.id} "${t2.title}" done in ${t2.attempts} attempt(s).`).join('\n')}

## Where it got stuck, and what a human did
${blocked.length ? blocked.map((b) => `- Task ${b.id} "${b.title}" ${b.status}: ${(b.reason || '').split('\n')[0]}`).join('\n') : '- No task stayed blocked.'}
${failedGates.length ? `- ${failedGates.length} gate failure(s) along the way (each one was retried or rolled back); the first was: ${failedGates[0].gate} ${failedGates[0].detail.split('\n')[0]}` : '- No gate failures.'}
- Human interventions: ${log.humanCount()}${humanNotes.length ? '\n' + humanNotes.map((n) => `  - ${n}`).join('\n') : ' (none).'}

## Cost
${state.usage.calls} model calls, ${state.usage.totalTokens} tokens. By model: ${models}.
`;
}
