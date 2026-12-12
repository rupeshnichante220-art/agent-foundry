# Software Factory

An autonomous, multi-agent software factory. Point it at a repository and a problem statement; it
reads the code, plans, implements, writes tests, runs the tests, type check and build, has the change
independently reviewed, commits as itself, pushes to the default branch, and reports progress.
Nobody edits code while it runs.

- Zero npm dependencies (Node 22+, so there is no `npm install` step). Works with any OpenAI-compatible endpoint, so free and open-weight
  models plug in with one URL and one key. Frontier providers are refused on purpose.
- Stack-aware: Node / TypeScript / React (npm, pnpm workspaces, split client/server repos), .NET,
  Python, Java, Go, Rust. Starts Docker Compose services and resets the database when the repo has them.
- New GitHub issues become new stories while it runs (it re-plans between tasks).
- Everything it does is written to `factory-logs/` in the target repo, prompts and responses included,
  and committed next to the code.

## Quick start

**You need:** [Node.js 22+](https://nodejs.org) and Git, plus an OpenAI-compatible model endpoint (a URL, an API key and a model name; a free or
open-weight model works, hosted or local such as Ollama). Optional: Docker and pnpm (for full-stack repos with a database), Chrome or Edge (for the
automatic browser check), and a GitHub token (to clone a private repo and push).

**1. Get it and check it works** (no install step, and no model needed for this):
```
git clone https://github.com/rupeshnichante220-art/agent-foundry.git
cd agent-foundry
npm test
```
`npm run drill` runs the longer offline rehearsal with a scripted fake model (a few minutes; Docker/pnpm/browser drills skip themselves if missing).

**2. Tell it which model to use** (environment variables, nothing is written to disk):

| | bash / zsh | PowerShell |
|---|---|---|
| model URL | `export FACTORY_BASE_URL=https://your-host/v1` | `$env:FACTORY_BASE_URL = 'https://your-host/v1'` |
| model name | `export FACTORY_MODEL=your-model` | `$env:FACTORY_MODEL = 'your-model'` |
| API key | `export FACTORY_API_KEY=...` | `$env:FACTORY_API_KEY = '...'` |

Local Ollama example: base URL `http://localhost:11434/v1`, any non-empty key. Frontier providers (Anthropic, OpenAI, Google) are refused on purpose.

**3. Try it on the small sample** (asks for anything not set, works on a throwaway copy):
```
bash scripts/demo.sh                                              # macOS / Linux / Git Bash
powershell -ExecutionPolicy Bypass -File scripts/demo.ps1         # Windows
```
It adds a `slugify` function with tests to a sample library. Expect a few minutes on a slow model. Then look at `work/slugify-demo/factory-logs/summary.md` and `FACTORY.md`.

**4. Run it on your own repository:**
```
node bin/run.js --repo-url https://github.com/<owner>/<repo>.git --request-file problem.md
```
Put the feature description in `problem.md`. Set `FACTORY_GITHUB_TOKEN` (or have Git signed in / SSH set up) so it can clone and push. It clones into `work/`, commits as `factory-bot` and pushes to the default branch. To keep your repo untouched while testing, point it at a fork or a throwaway copy. It also accepts a local folder: `--repo <folder>` (no push unless the folder has an `origin`).

**5. Watch it:** `node bin/monitor.js` and open http://localhost:8787. Everything is also in `factory-logs/` inside the repo it worked on.

Developed and tested on Windows 11; the code is plain Node and avoids platform-specific tools, but macOS/Linux runs are less exercised. Full guide, options, stages, questions, crash recovery, status reporting and troubleshooting: **[INSTRUCTION.md](INSTRUCTION.md)**.

## Pipeline

```
setup -> explore -> baseline -> plan -> build loop -> verify -> docs -> done
build loop, per task: code -> tests -> type check -> standards -> independent review -> commit -> push
```

| Agent | File | Job |
|---|---|---|
| Explorer | `src/agents/explorer.js` | stack, commands, layout, summary; before anything is planned |
| Planner | `src/agents/planner.js` | tasks with acceptance criteria, assumptions, questions |
| Coder | `src/agents/coder.js` | one task: new files whole, existing files by search/replace edits (`src/edits.js`) |
| Tester | `src/agents/tester.js` | tests in the project's own framework |
| Standards | `src/agents/standards.js` | hard rules without a model, then model review against `standards/checklist.md` |
| Reviewer | `src/agents/reviewer.js` | second, independent check of the diff before every push |
| Browser Tester | `src/webcheck.js` | starts the app, plans and runs click-through steps in the installed Chrome or Edge, keeps screenshots |

Verdicts on tests, type check and build come from running the real commands, never from a model.

## Safety rails
- Only the factory commits (its own git identity). Existing tests must still pass; a baseline is recorded first.
- Budgets: total tokens, attempts per task (3), task/run/command timeouts. A stuck task is rolled back and reported.
- A failed status report or a failed push never crashes the run; the report is queued locally.
- Hard checks reject committed secrets, auth tokens in `.npmrc`, and (when a Sunset UI package is present)
  restyling of its components, raw colours, other UI kits.

## Develop and test
```
npm test          # unit tests
npm run drill     # offline drills with a scripted fake model: retries, crash + resume, GitHub clone/push/issues,
                  # watch mode, questions, second review, budgets, C# and split-repo stacks
npm run scan      # secrets, frontier-model usage and branding scan; run before every push
```
The drills prove the plumbing. They do not measure how well a real model codes.

## Licence
MIT, see [LICENSE](LICENSE).
