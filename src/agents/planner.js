import { FatalError } from '../llm.js';

// Agent 2 - PLANNER. Turns a request (or a mid-run change request) into small,
// testable tasks. Records assumptions instead of silently guessing.
// Handoff -> { assumptions:[], tasks:[{id,title,acceptance:[],files:[]}] }
const SYSTEM = `You are the Planner of an autonomous software factory.
Split the request into 1-6 SMALL tasks that can each be implemented and verified independently, in dependency order.
Every task needs concrete, testable acceptance criteria. Do not invent requirements; if something is ambiguous, state your assumption in "assumptions".
If the request is unclear in a way that changes what you would build, add it to "questions" with the assumption you will make if nobody answers. Do not ask about trivia.
Reply with ONLY JSON:
{"assumptions":["..."],"questions":[{"question":"...","assumption":"what you will do if unanswered"}],"tasks":[{"title":"...","acceptance":["observable behaviour 1","..."],"files":["likely/path.ext"]}]}`;

function normalise(o, max, prefix) {
  const tasks = (o.tasks || []).slice(0, max).map((t, i) => ({
    id: `${prefix}${i + 1}`,
    title: String(t.title).slice(0, 200),
    acceptance: Array.isArray(t.acceptance) ? t.acceptance.map(String) : [],
    files: Array.isArray(t.files) ? t.files.map(String) : [],
    status: 'pending',
    attempts: 0,
  }));
  const questions = (Array.isArray(o.questions) ? o.questions : [])
    .filter((q) => q && typeof q.question === 'string')
    .slice(0, 3)
    .map((q) => ({ question: q.question, assumption: String(q.assumption ?? '') }));
  return { assumptions: Array.isArray(o.assumptions) ? o.assumptions.map(String) : [], questions, tasks };
}

export async function plan({ llm, log, config, request, codebase, done = [], change = null, prefix = 't' }) {
  const max = config.budgets.maxTasks;
  const user = [
    `REQUEST:\n${request}`,
    change ? `CHANGE_REQUEST (arrived mid-run, must be incorporated; plan ONLY the remaining work):\n${change}` : '',
    done.length ? `ALREADY DONE (do not redo):\n${done.map((t) => `- ${t.title}`).join('\n')}` : '',
    `CODEBASE: ${codebase.summary}\nSTACK: ${codebase.stack}\nTESTS RUN WITH: ${codebase.testCmd}`,
    `FILES (first 120):\n${codebase.files.slice(0, 120).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  try {
    const o = await llm.json({
      role: 'planner',
      system: SYSTEM,
      user,
      validate: (x) => (Array.isArray(x?.tasks) && x.tasks.length && x.tasks.every((t) => typeof t?.title === 'string') ? null : '"tasks" must be a non-empty array of objects with a string "title"'),
    });
    return normalise(o, max, prefix);
  } catch (e) {
    if (e instanceof FatalError) throw e;
    log.event('planner_fallback', { error: e.message });
    const text = change || request;
    return {
      assumptions: ['Planner failed; treating the whole request as a single task.'],
      questions: [],
      tasks: [{ id: `${prefix}1`, title: text.slice(0, 120), acceptance: [text.slice(0, 400)], files: [], status: 'pending', attempts: 0 }],
    };
  }
}
