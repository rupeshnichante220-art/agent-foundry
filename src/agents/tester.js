import { renderFiles, stackHints } from '../context.js';
import { resolveChanges } from '../edits.js';

// Agent 4 - TESTER. Writes automated tests for the task's acceptance criteria
// using the project's existing test framework. (Running them is the
// orchestrator's job, so the verdict comes from a real process, never a model.)
// Handoff -> { files:[{path,content}], notes }
const SYSTEM = `You are the Tester of an autonomous software factory. Write automated tests for ONE task.
Reply with ONLY JSON: {"files":[{"path":"relative/path","content":"FULL content of a NEW test file"}],"edits":[{"path":"existing/test/file","search":"exact existing text","replace":"new text"}],"notes":"one line"}
Rules: when asserting an HTTP status, pass the response body as the assertion message (for example expect(res.statusCode, res.body).toBe(200)) so a failure shows the real error; use the project's EXISTING test framework and file naming conventions (copy the style of the sample test); cover every acceptance criterion plus at least one edge case and one invalid-input case; tests must be deterministic and must not call the network; prefer a NEW test file next to the existing ones; to add tests to an EXISTING test file use "edits" (search copied exactly, matching once; keep all existing tests); a new file is COMPLETE content; never modify source files.`;

export async function writeTests({ llm, ws, codebase, task, written }) {
  const sample = codebase.testSample ? ws.read(codebase.testSample) : null;
  const user = [
    `TASK_ID: ${task.id}`,
    `TASK: ${task.title}`,
    `ACCEPTANCE CRITERIA:\n${task.acceptance.map((a) => `- ${a}`).join('\n') || '- (none given)'}`,
    `STACK: ${codebase.stack}   TEST COMMAND: ${codebase.testCmd}`,
    codebase.docs ? `PROJECT DOCUMENTATION (authoritative; test against its rules):\n${codebase.docs.slice(0, 12000)}` : '',
    stackHints(codebase) ? `STACK NOTES:\n${stackHints(codebase)}` : '',
    `SOURCE JUST WRITTEN:\n${renderFiles(written)}`,
    sample ? `SAMPLE EXISTING TEST (${codebase.testSample}) - copy this style:\n${sample.slice(0, 8000)}` : 'No existing tests found; use the standard framework for this stack.',
  ].join('\n\n');
  const out = await llm.json({ role: 'tester', system: SYSTEM, user, validate: (o) => resolveChanges(ws, o, { allowEmpty: true }).error || null });
  return { files: resolveChanges(ws, out, { allowEmpty: true }).files, notes: out.notes };
}
