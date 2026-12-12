# INSTRUCTION: run the factory, start a job, follow it

## 1. What you need
- Node 22+ (the built-in WebSocket is used by the browser check), Git. For full-stack repos also pnpm 10 (or the repo's package manager) and Docker (for databases).
  The built-in browser check uses the Chrome or Edge you already have; only a repo's own Playwright tests need `npx playwright install chromium`.
- Behind a company proxy that re-signs HTTPS ("self-signed certificate in certificate chain" from npm, pnpm or Playwright): set `NODE_OPTIONS=--use-system-ca` first so Node trusts the Windows certificate store.
- An OpenAI-compatible model endpoint (URL + key) serving a free or open-weight model.
- A GitHub token (or SSH access) that can clone and push to the target repository.
- If the target repo uses a private package registry, that registry's token must already be in your home-folder `.npmrc`.

## 2. Configure (environment variables, no file edits)
```
FACTORY_BASE_URL     model endpoint, ending in /v1
FACTORY_MODEL        model name           (FACTORY_CHEAP_MODEL optional, for summaries and reviews)
FACTORY_API_KEY      model key
FACTORY_GITHUB_TOKEN token for clone / push / issues (omit to use SSH or a signed-in git)
FACTORY_REPORT_URL   status server (optional)     FACTORY_TEAM_TOKEN  its bearer token
```
`FACTORY_UI_KIT=none` forbids the Sunset UI package in new code: the coder is told to use plain React and the app's own components, and the standards gate rejects any added import from `sunset-ui`. (The package must still be installable if the existing app already depends on it.)
Optional: `FACTORY_TEST_COMMAND`, `FACTORY_ENV_SETUP` (commands separated by `;;`), `FACTORY_ISSUE_POLL_MS`, `FACTORY_ASK_WAIT_MS`.
Tuned for a shared model at ~12-15 tokens/s: a model call may take up to 10 minutes, a 502/503 waits 15 s before retrying, and the factory runs ONE agent at a time (the host asks teams not to run many in parallel). Keep prompts focused: the server caches the start of a prompt, so the factory keeps its system prompts stable.
Budgets and the git identity live in `factory.config.json`.

## 3. Start a job
Write the problem statement to a file, then:
```
node bin/run.js --repo-url https://github.com/<owner>/<repo>.git --request-file problem.md
```
The factory clones the repo into `work/`, works on the default branch and pushes every commit.
Use `--repo <folder>` for a local clone, `--no-watch` to exit after finishing instead of waiting for new issues.

## 4. Follow the job through each stage
| Stage | What happens | Where to look |
|---|---|---|
| setup | install dependencies, start Docker services | `factory-logs/events.jsonl` (`setup`) |
| explore | reads the repo, finds test / type-check / build commands | `explored` event |
| baseline | runs the existing tests and checks | gate `baseline` |
| plan | tasks, assumptions, questions | `factory-logs/state.json` |
| build | per task: code, tests, type check, standards, review, commit, push | gates and `task_done` events |
| verify | database reset, tests, type check, build, then the app is started and clicked through in your installed Chrome or Edge (screenshots in `factory-logs/screenshots/`) | gates `verify`, `browser` |
| docs | README section, `FACTORY.md`, logs committed | `FACTORY.md` |

Live view: `node bin/monitor.js [repo folder]`, then open http://localhost:8787 (reads `factory-logs/status.json`; with no folder it follows the newest run under `work/` and `samples/`).
Raw trail: `factory-logs/events.jsonl`; every prompt and response: `factory-logs/calls/`.

## 5. While it runs
- **New work:** open a GitHub issue in the repo (it is polled every 30 s), or save text as `factory-logs/inbox/<name>.md`.
- **Questions:** when the spec is unclear the factory writes `factory-logs/questions/qN.md`, reports `waiting_on_human`, and waits
  (default 60 s) before deciding on its own and recording the decision. Answer with `node bin/answer.js <repo folder> N "answer"`.
- **Crash or restart:** `node bin/run.js --resume <repo folder>` undoes the half-finished task and continues; finished work is not redone.
- **Log any manual action:** `node bin/human.js <repo folder>/factory-logs "what and why"`; it is counted in the status reports.

## 5a. How code is changed
New files are written whole. Existing files are changed with small search/replace edits (`src/edits.js`): fast on a slow model, and it cannot drop code the model never saw. A quote that is not found, or matches twice, is sent back to the model to fix.

## 5b. Click through the app in a real browser (no download)
`node bin/browser-check.js --url http://localhost:5173 --expect "Sign in" --click "text=Sign in" --type "#email=a@b.c" --shot shot.png`
The factory does this itself in the verify stage: it starts the app (root `dev` script, or `FACTORY_WEB_START`; page URL from the dev server output, or `FACTORY_WEB_URL`), a model plans clicks from the real page, and failures become a fix task. An app that cannot start is reported but not "fixed" with code. Switch off with `web.enabled=false` in `factory.config.json`.
The stand-alone tool uses the Chrome or Edge already installed (set `FACTORY_BROWSER` to pick one). Steps run in order; exit code 1 on any failed step
or script error on the page, with a `browser-check-failed.png` screenshot. Code: `src/browser.js`.

## 6. Status reports
Three message kinds are POSTed to `<FACTORY_REPORT_URL>/v1/events` with `Authorization: Bearer <FACTORY_TEAM_TOKEN>`:
`pipeline` (the stage names) once at the start, a `heartbeat` every 60 s (stage, status = working | blocked | waiting_on_human | done, what it is doing now,
tests passed/failed, human interventions, token usage by model) and `done` at the end. See `src/report.js`.

## 7. Check your setup before a real job
`npm test && npm run drill && npm run scan`

Full demo on a throwaway copy of the sample: `bash scripts/demo.sh` (macOS / Linux / Git Bash) or `powershell -ExecutionPolicy Bypass -File scripts/demo.ps1` (Windows, any tab).

## 8. Troubleshooting: endpoint security software
Installing a Node project writes thousands of files, and managed antivirus / endpoint-protection agents can react to that. Signs: the factory
process dies suddenly (exit code 1073741845 on Windows, `0x40000015`) during `pnpm install`, or a script such as `bin/run.js` vanishes
from the folder. Restore it with `git checkout -- bin/run.js`, look in the security product's report/quarantine for the file, and ask your IT
team to exclude the factory folder and its `work/` folder BEFORE a real run. Do not rely on turning protection off yourself.
