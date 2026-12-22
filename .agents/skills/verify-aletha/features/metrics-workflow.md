---
covers:
  - "packages/core/src/metrics-workflow*"
  - "packages/core/src/gate-workflow.ts"
  - "packages/core/src/gate-workflow-steps.ts"
  - "packages/cli/src/metrics/workflow*"
last_verified: 2026-12-22
status: verified
---

# metrics workflow

## Sub-features

- `aletha metrics workflow --cli "<command line>" [--install "<command>"]` prints the daily GitHub
  Actions run of K-2 for a repository: save it as `.github/workflows/aletha-metrics.yml`. The same
  inputs give the same bytes; the command reads and writes no file.
- The file: triggers `schedule` (daily) and `workflow_dispatch` only; one job, only on the default
  branch, with `contents: read`, `actions: read` and `pull-requests: read`; the token in the `env` of
  the fetch step only; every action pinned by commit SHA.
- The job: check out the whole history, Node 24, the install when given, restore the snapshot of the
  last run, `metrics fetch --allow-rate-limit`, save the snapshot, compute `summary.csv`,
  `summary.json` (30 daily rows, pinned to the latest schema at rendering) and `changes.csv` offline,
  show the latest row in the job summary, upload the three files as one artifact for 90 days.
- GitHub's rate limit is a warning on a green run; any other failure of the fetch turns it red.
- Refused with `metrics workflow: <input>: <problem>` on stderr, nothing on stdout, exit 1: a blank
  input, a character outside printable ASCII (a line break), `${{`, an `--install` without
  `--ignore-scripts` (or `--mode=skip-build`). `--cli` has no default.
- `aletha init` prints the command as a next step on a repository with GitHub Actions while the file is
  missing (feature `init`).

## How to get to it (user POV)

`npx aletha metrics workflow --cli 'npx aletha' --install 'npm ci --ignore-scripts' > .github/workflows/aletha-metrics.yml`,
commit it, and after the merge start it once by hand (Actions, aletha-metrics, Run workflow). The files
are under the run's Artifacts. During development the command is
`node packages/cli/src/bin.ts metrics workflow`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs metrics-workflow`. It prints the file for an npm
repository and asserts its triggers, the default-branch condition, the permissions, the install and
fetch steps and the artifact's paths; that with and without `--install` the token stands in one place,
nothing can write and all five actions are pinned; then the refusals of an expression, a blank and an
unsafe install and a missing `--cli`.

## Gotchas

- The factory's workflows restore the snapshot this run saves (`restoreSnapshot`): a cache entry is found only
  under the same path, so a change of the path or the key changes both.
- The checkout, Node and upload steps are those of the pull-request workflow
  (`packages/core/src/gate-workflow-steps.ts`), so its Node setup caches nothing here either
  (`package-manager-cache: false`, #1226).
- Nothing here runs on GitHub. `packages/cli/src/metrics/workflow.test.ts` parses the file with the
  reader this repository's own workflows are tested with and has bash parse its scripts; the scripts
  use GNU `date -d` and `jq`, which the `ubuntu-latest` image has.
- `--cli` is a prefix its arguments are appended to: quote it as one word, and do not end it in a
  shell comment or operator.
- This repository's own run is `.github/workflows/metrics.yml` with its wrapper, not this file
  (`docs/architecture/metrics-daily-run.md` says what differs).
