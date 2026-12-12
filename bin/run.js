#!/usr/bin/env node
import fs from 'node:fs';
import { runFactory } from '../src/factory.js';

const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
}
if (args.help || (!args.resume && !args.repo && !args['repo-url'])) {
  console.log(`Usage:
  node bin/run.js --repo-url <git url> --request-file problem.md     clone, work on the default branch, push each commit
  node bin/run.js --repo <local folder> --request "<feature request>" work in a local clone (no push unless it has an origin)
  node bin/run.js --resume <repo folder>                              resume after a crash
Options: --workdir <dir> (where to clone)  --github-repo owner/name (issue source if the URL is not github.com)
         --no-watch (exit after the first finish instead of waiting for new issues)  --config <file>
Env: FACTORY_BASE_URL FACTORY_MODEL FACTORY_CHEAP_MODEL FACTORY_API_KEY
     FACTORY_GITHUB_TOKEN (clone/push/issues)  FACTORY_REPORT_URL FACTORY_TEAM_TOKEN
     FACTORY_TEST_COMMAND FACTORY_ENV_SETUP FACTORY_ISSUE_POLL_MS FACTORY_ASK_WAIT_MS`);
  process.exit(args.help ? 0 : 2);
}
const request = args['request-file'] ? fs.readFileSync(args['request-file'], 'utf8').trim() : args.request;
if (!args.resume && !request) {
  console.error('Provide --request or --request-file');
  process.exit(2);
}
try {
  const { state, runDir } = await runFactory({
    repo: args.repo,
    repoUrl: args['repo-url'],
    workdir: args.workdir,
    githubRepo: args['github-repo'],
    request,
    resume: args.resume,
    config: args.config,
    noWatch: Boolean(args['no-watch']),
  });
  console.log(`\nOutcome: ${state.outcome}\nLogs: ${runDir}\nSummary: ${runDir}/summary.md`);
  process.exit(state.outcome === 'success' ? 0 : 1);
} catch (e) {
  console.error(`factory could not start: ${e.message}`);
  process.exit(2);
}
