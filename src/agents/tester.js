import { renderFiles, validateFiles, stackHints } from '../context.js';

// Agent 4 - TESTER. Writes automated tests for the task's acceptance criteria
// using the project's existing test framework. (Running them is the
// orchestrator's job, so the verdict comes from a real process, never a model.)
// Handoff -> { files:[{path,content}], notes }
const SYSTEM = `You are the Tester of an autonomous software factory. Write automated tests for ONE task.
Reply with ONLY JSON: {"files":[{"path":"relative/path","content":"FULL test file content"}],"notes":"one line"}
Rules: use the project's EXISTING test framework and file naming conventions (copy the style of the sample test); cover every acceptance criterion plus at least one edge case and one invalid-input case; tests must be deterministic and must not call the network; COMPLETE file contents only; never modify source files.`;

export async function writeTests({ llm, ws, codebase, task, written }) {
  const sample = codebase.testSample ? ws.read(codebase.testSample) : null;
  const user = [
    `TASK_ID: ${task.id}`,
    `TASK: ${task.title}`,
    `ACCEPTANCE CRITERIA:\n${task.acceptance.map((a) => `- ${a}`).join('\n') || '- (none given)'}`,
    `STACK: ${codebase.stack}   TEST COMMAND: ${codebase.testCmd}`,
    stackHints(codebase) ? `STACK NOTES:\n${stackHints(codebase)}` : '',
    `SOURCE JUST WRITTEN:\n${renderFiles(written)}`,
    sample ? `SAMPLE EXISTING TEST (${codebase.testSample}) - copy this style:\n${sample.slice(0, 3000)}` : 'No existing tests found; use the standard framework for this stack.',
  ].join('\n\n');
  return llm.json({ role: 'tester', system: SYSTEM, user, validate: validateFiles });
}
