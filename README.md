# Software Factory

An autonomous, multi-agent software factory. Point it at a repository and a problem statement; it
reads the code, plans, implements, writes tests, runs the tests, type check and build, has the change
independently reviewed, commits as itself, pushes to the default branch, and reports progress.
Nobody edits code while it runs.

- Zero npm dependencies (Node 20+). Works with any OpenAI-compatible endpoint, so free and open-weight
  models plug in with one URL and one key. Frontier providers are refused on purpose.
- Stack-aware: Node / TypeScript / React (npm, pnpm workspaces, split client/server repos), .NET,
  Python, Java, Go, Rust. Starts Docker Compose services and resets the database when the repo has them.
- New GitHub issues become new stories while it runs (it re-plans between tasks).
- Everything it does is written to `factory-logs/` in the target repo, prompts and responses included,
  and committed next to the code.

See **[INSTRUCTION.md](INSTRUCTION.md)** for how to run it, start a job and follow the job through each stage.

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
