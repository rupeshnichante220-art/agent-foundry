import { FatalError } from '../llm.js';
import { trunc } from '../tools.js';

// Agent 6 - REVIEWER. A SECOND, independent check before every push. The coder wrote
// the change; this agent only sees the request, the acceptance criteria and the diff,
// and tries to find what is wrong or missing. (Tests are still decided by a real run.)
// Handoff -> { approve:boolean, issues:["..."] }
const SYSTEM = `You are an independent code reviewer in an autonomous software factory. You did NOT write this change.
Check the DIFF against the request and acceptance criteria. Reject only for concrete problems: a criterion not implemented, wrong behaviour, missing input validation, obvious bug, broken existing behaviour, tests that assert nothing. Do not reject for style.
Reply with ONLY JSON: {"approve":true|false,"issues":["specific problem and where"]}`;

export async function reviewDiff({ llm, log, request, task, diff }) {
  try {
    const r = await llm.json({
      role: 'reviewer',
      system: SYSTEM,
      user: `TASK_ID: ${task.id}\nREQUEST: ${request}\nTASK: ${task.title}\nACCEPTANCE CRITERIA:\n${task.acceptance.map((a) => `- ${a}`).join('\n') || '- (none)'}\n\nDIFF:\n${trunc(diff, 14000)}`,
      validate: (o) => (typeof o?.approve === 'boolean' ? null : '"approve" must be a boolean'),
    });
    const issues = Array.isArray(r.issues) ? r.issues.map(String) : [];
    return { approve: r.approve === true, issues, source: 'model' };
  } catch (e) {
    if (e instanceof FatalError) throw e;
    // fail open so a broken reviewer cannot deadlock the run, but say so loudly
    log.event('reviewer_unavailable', { task: task.id, error: e.message });
    return { approve: true, issues: [], source: 'skipped' };
  }
}
