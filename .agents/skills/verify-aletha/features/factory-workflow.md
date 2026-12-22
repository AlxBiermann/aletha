---
covers:
  - "packages/core/src/factory-workflow*"
  - "packages/core/src/app-token-step.ts"
  - "packages/core/src/metrics-workflow.ts"
  - "packages/core/src/gate-workflow.ts"
  - "packages/cli/src/factory/workflow*"
last_verified: 2026-12-22
status: verified
---

# factory workflow

## Sub-features

- `aletha factory workflow <merge|watch|revert> --cli "<command line>" [--install "<command>"]` prints the GitHub Actions file that runs the automation; save it as `.github/workflows/aletha-factory-<name>.yml`. The same inputs give the same bytes; the command reads and writes no file.
- `merge`: when the gate workflow `aletha` ends, hourly and by hand. `watch`: after the daily metrics run, after every post-merge run, daily and by hand. `revert`: on every push to the default branch, by hand, and started by the merge run after every merge.
- The job that can write checks out the default branch and nothing else, has the token in one step, and holds each permission once under a comment that says why. Every action is pinned.
- `revert` has two jobs: `check` runs the merged code for at most 6 minutes without a secret and without write access; `act` reverts and only reads its result file. `--app-install` is what the app and its browser need, in `check` only.
- `--app-id-var <name> --app-key-secret <name>` name a variable with the client ID and a secret with the key of the team's own GitHub App: its token does the work, limited to what the job needs, and the job's own token only reads.
- Refused: an unknown name; a command that is blank, holds `${{` or a character outside printable ASCII; an `--install` that leaves lifecycle scripts on; an App named by half.

## How to get to it (user POV)

`aletha factory workflow merge --cli "npx aletha" --install "npm ci --ignore-scripts" > .github/workflows/aletha-factory-merge.yml`. `aletha factory check` names an automation that is on and whose file is missing. During development the command is `node packages/cli/src/bin.ts factory workflow`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-workflow`. It prints all three files with and without an App and asserts the triggers, the checkout, the commands, the one token place and the pins, then the refusals.

## Gotchas

- The files are proven as data and their commands against a stub; none has run on GitHub.
- Without an App nothing the revert opens starts a check: a person approves its workflows (`docs/architecture/factory.md`, "Tokens").
- `concurrency.queue: max` is GitHub's setting that lets more than one run wait. A GitHub Enterprise Server that does not know it refuses the file.
