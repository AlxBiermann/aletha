# Mutation score

How many small faults planted in `packages/core/src` the unit tests notice (#615). The gate proves
that the tests pass, not that they would fail on a wrong change; this number says how far that holds
for the pure code every gate verdict rests on.

Decided by the owner on 2026-12-21: weekly, no floor. It is no gate row, no required check and no
column of `aletha metrics summary`.

- **Run:** `.github/workflows/mutation.yml` (job `mutation`, protected), Sundays and by hand
  (`gh workflow run mutation`), on `main` only: contents read, no token in a step, no secret, install
  without lifecycle scripts, pinned actions.
- **Tool:** StrykerJS and its vitest runner, root devDependencies pinned to one exact version. None
  of the packages they add has an install script. `stryker.config.json` is outside `agentPaths`, so a
  change to it waits for the owner.
- **What counts:** `tools/ci/mutation-score.mjs` prints Stryker's own score, detected (killed or timed
  out) over detected plus undetected (survived or without coverage), the counts behind it and the
  ten files with the most undetected mutants. It refuses a report of another schema, of an
  unfinished run or without a mutant that counts, so none of these reads as 100 %.
- **What is left out:** static mutants (`ignoreStatic`), which run only while a module loads (tables,
  schemas): each would need a new environment and every test.
- **What it does not see:** only the tests in `packages/core/src` run. A core module that only the
  CLI's tests exercise reads as "without coverage", such as `metrics-workflow.ts` with 108 mutants
  and a score of 0. That is a gap in the core tests, not proof of an untested behaviour.
- **Where to look:** Actions → mutation → the job summary; the whole report is the artifact
  `mutation-report`, kept 90 days. A failed scheduled run opens no issue.

## Time

Measured on 2026-12-22 on an Apple Silicon machine with 10 cores and 4 workers, next to other work.
The whole package was not run:

| Input                                       | Mutants            | Time                | Score of the sample |
| ------------------------------------------- | ------------------ | ------------------- | ------------------- |
| `level.ts`, `sarif.ts`                      | 690 (41 static)    | 52 s                | 94.6 %              |
| every 16th file of the package, 7 files     | 1424 (494 static)  | 2 min 38 s          | 80.5 %              |
| all 109 files, the test run without mutants | 19 802 (not split) | 28 s, no mutant run | none                |

Scaled by the mutants that ran, the package takes about 15 to 50 minutes there. A hosted runner
has fewer and slower cores, so the job has 180 minutes and is not split. When the first run on
`main` shows another picture, change `timeout-minutes` or split the run by files (`--mutate`; the
package has no folders).

Locally: `pnpm exec stryker run --concurrency 4 --mutate packages/core/src/level.ts`, then
`node tools/ci/mutation-score.mjs .aletha/.cache/mutation/report.json`.
