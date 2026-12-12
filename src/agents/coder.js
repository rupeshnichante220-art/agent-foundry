import { relevantFiles, renderFiles, validateFiles, standardsBrief, stackHints } from '../context.js';

// Agent 3 - CODER. Implements ONE task. Writes complete files (open models
// handle whole-file output far more reliably than diffs).
// Handoff -> { files:[{path,content}], notes }
const SYSTEM = `You are the Coder of an autonomous software factory. Implement ONE task in the given repository.
Reply with ONLY JSON: {"files":[{"path":"relative/path","content":"FULL new content of the file"}],"notes":"one line"}
Rules: return COMPLETE file contents (never diffs or "..." placeholders); touch only files you need; match the existing language, style and structure; keep exports/APIs that other code or tests use; put source in the right place; never include secrets or credentials; do not write tests (a Tester agent does that).
If PREVIOUS FAILURE is shown, fix the root cause it reveals.`;

export async function code({ llm, ws, codebase, request, task, feedback }) {
  const files = relevantFiles(ws, codebase.files, task);
  const user = [
    `TASK_ID: ${task.id}`,
    `OVERALL REQUEST: ${request}`,
    `TASK: ${task.title}`,
    `ACCEPTANCE CRITERIA:\n${task.acceptance.map((a) => `- ${a}`).join('\n') || '- (none given)'}`,
    `STACK: ${codebase.stack}\nCODEBASE: ${codebase.summary}\nCONVENTIONS: ${codebase.conventions.join('; ') || '(none)'}`,
    stackHints(codebase) ? `STACK NOTES:\n${stackHints(codebase)}` : '',
    standardsBrief(codebase, request + ' ' + task.title) ? `MANDATORY STANDARDS (a checker will reject violations):\n${standardsBrief(codebase, request + ' ' + task.title)}` : '',
    `CURRENT FILES:\n${renderFiles(files)}`,
    feedback ? `PREVIOUS FAILURE (your last attempt did not pass):\n${feedback}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return llm.json({ role: 'coder', system: SYSTEM, user, validate: (o) => validateFiles(o) || (o.files.length ? null : 'files must not be empty') });
}
