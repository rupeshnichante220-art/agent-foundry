import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The model, endpoint, reporting URL and test command are the only things that
// should change between the rehearsal and the real event. Everything can be
// overridden by environment variable so no file needs editing on the day.
export function loadConfig(file) {
  const p = file || process.env.FACTORY_CONFIG || path.join(ROOT, 'factory.config.json');
  const c = JSON.parse(fs.readFileSync(p, 'utf8'));
  const e = process.env;
  if (e.FACTORY_BASE_URL) c.llm.baseUrl = e.FACTORY_BASE_URL;
  if (e.FACTORY_MODEL) c.llm.model = e.FACTORY_MODEL;
  if (e.FACTORY_CHEAP_MODEL) c.llm.cheapModel = e.FACTORY_CHEAP_MODEL;
  if (e.FACTORY_SERVER_ERROR_WAIT_MS) c.llm.serverErrorWaitMs = Number(e.FACTORY_SERVER_ERROR_WAIT_MS);
  if (e.FACTORY_REPORT_URL) c.report.url = e.FACTORY_REPORT_URL;
  if (e.FACTORY_REPORT_INTERVAL_MS) c.report.intervalMs = Number(e.FACTORY_REPORT_INTERVAL_MS);
  if (e.FACTORY_TEST_COMMAND) c.testCommand = e.FACTORY_TEST_COMMAND;
  if (e.FACTORY_TEAM) c.team = e.FACTORY_TEAM;
  if (e.FACTORY_GITHUB_API) c.github.apiBase = e.FACTORY_GITHUB_API;
  if (e.FACTORY_ISSUE_POLL_MS) c.github.pollMs = Number(e.FACTORY_ISSUE_POLL_MS);
  if (e.FACTORY_ISSUES_EXISTING) c.github.includeExisting = e.FACTORY_ISSUES_EXISTING === '1';
  if (e.FACTORY_ASK_WAIT_MS) c.ask.waitMs = Number(e.FACTORY_ASK_WAIT_MS);
  if (e.FACTORY_GIT_NAME) c.gitIdentity.name = e.FACTORY_GIT_NAME;
  if (e.FACTORY_GIT_EMAIL) c.gitIdentity.email = e.FACTORY_GIT_EMAIL;
  return c;
}
