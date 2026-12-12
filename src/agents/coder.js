import { relevantFiles, renderFiles, standardsBrief, stackHints } from '../context.js';
import { resolveChanges } from '../edits.js';

// Agent 3 - CODER. Implements ONE task. New files are written whole; EXISTING files are changed with
// small search/replace edits (fast on a slow model, and it cannot drop code the model did not see).
// Handoff -> { files:[{path,content}], notes }   (edits are resolved to complete files before this returns)
const SYSTEM = `You are the Coder of an autonomous software factory. Implement ONE task in the given repository.
Reply with ONLY JSON:
{"files":[{"path":"relative/path","content":"FULL content of a NEW file"}],"edits":[{"path":"existing/file","search":"exact text to replace","replace":"new text"}],"notes":"one line"}
How to change code:
- NEW file: put it in "files" with its COMPLETE content (never "..." placeholders).
- EXISTING file: use "edits". "search" must be copied EXACTLY from CURRENT FILES (same indentation) and match exactly ONCE, so include a line or two of context. Keep each edit small. Several edits per file are fine, applied in order. Only rewrite an existing file whole (in "files") if it is short and you are changing most of it.
- To add code, search for a nearby line and put it back in "replace" together with the new code.
Rules: touch only files you need; match the existing language, style and structure; keep exports/APIs that other code or tests use; put source in the right place; never include secrets or credentials; do not write tests (a Tester agent does that).
If PREVIOUS FAILURE is shown, fix the root cause it reveals.`;

export async function code({ llm, ws, codebase, request, task, feedback }) {
  const files = relevantFiles(ws, codebase.files, task);
  const user = [
    `TASK_ID: ${task.id}`,
    `OVERALL REQUEST: ${request}`,
    `TASK: ${task.title}`,
    `ACCEPTANCE CRITERIA:\n${task.acceptance.map((a) => `- ${a}`).join('\n') || '- (none given)'}`,
    `STACK: ${codebase.stack}\nCODEBASE: ${codebase.summary}\nCONVENTIONS: ${codebase.conventions.join('; ') || '(none)'}`,
    codebase.docs ? `PROJECT DOCUMENTATION (authoritative; follow its rules, formulas and data model exactly):\n${codebase.docs.slice(0, 20000)}` : '',
    stackHints(codebase) ? `STACK NOTES:\n${stackHints(codebase)}` : '',
    standardsBrief(codebase, request + ' ' + task.title) ? `MANDATORY STANDARDS (a checker will reject violations):\n${standardsBrief(codebase, request + ' ' + task.title)}` : '',
    `CURRENT FILES:\n${renderFiles(files)}`,
    feedback ? `PREVIOUS FAILURE (your last attempt did not pass):\n${feedback}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const truncated = new Set(files.filter((f) => f.truncated).map((f) => f.path));
  const out = await llm.json({
    role: 'coder',
    system: SYSTEM,
    user,
    // on a retry (feedback shown) an unchanged reply is allowed: the factory re-runs the gates and counts the attempt
    validate: (o) => resolveChanges(ws, o, { truncated, allowEmpty: Boolean(feedback) }).error || null,
  });
  return { files: resolveChanges(ws, out, { truncated, allowEmpty: Boolean(feedback) }).files, notes: out.notes };
}
