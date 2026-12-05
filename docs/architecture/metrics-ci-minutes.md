# CI minutes

`--github <file>` on `metrics changes` and `metrics summary` (core:
`packages/core/src/metrics-ci.ts`, pure; the jobs come from `metrics fetch`,
`packages/cli/src/metrics/jobs.ts`). PRD: cost per merged PR is "tokens plus compute"; this is the
compute part, and only the compute that ran on GitHub Actions. The token part comes from the
bundles' usage files (#636; [Metrics](metrics.md), [Usage](usage.md)).

- **CI minute**: runner time, not billed time. A job counts `completedAt − startedAt` in whole
  seconds (a fraction of a second is dropped; a job that completed before it started counts 0);
  the seconds are summed over every job of every attempt of the runs counted, then turned into
  minutes rounded half up to one decimal in whole numbers: `⌊(2s + 6) / 12⌋ / 10`, and per change
  `⌊(2s + 6n) / 12n⌋ / 10` for `n` changes. Jobs of one run that run in parallel all count, so
  runner time can exceed a run's wall-clock time; the time a job waits for a runner does not
  count. These are not GitHub's billed minutes: GitHub bills private repositories per job rounded
  up to the whole minute and weighted by the runner's operating system, and the jobs listing
  carries no billed figure, so billed minutes are not available from this data.
- **Changes**: `ci_minutes` of a change sums the jobs of the runs of its PR, matched as for the
  flake rate (`pullOfChange`, `pullRuns`, `pullCovered`), but every event and workflow counts: a
  `pull_request_target` run (here `protected-paths`, red by design) still costs compute. The push
  run on `main` after the merge (`headSha` = `mergeCommit`) is not among the PR's runs and not
  added: the ticket defines a change's runs as #253 matches them, and that run checks `main`, not
  the PR; it counts in the summary's `ci_minutes` of its day. Empty when `ci_runs` is (no PR, or
  one created before `since`), when the snapshot holds no job data at all, and when one of the
  PR's runs lacks job data (unfinished, or not fetched before a rate limit): never a part. Text
  appends `ci_minutes=<m>` and the line
  `ci minutes: <m> of <n> changes; <p> without their runs in the snapshot, <j> with a run without job data`;
  for a snapshot without any job data
  ``not measured: ci_minutes (the snapshot holds no job data; write it again with `aletha metrics fetch`)``.
- **Summary**: `ci_minutes` sums every job of the snapshot that started in the window (by the UTC
  day of its `startedAt`), whatever its branch, event or workflow, so the compute of PRs that
  were never merged, of `main` and of scheduled runs is part of the cost; `ci_minutes_per_change`
  divides it by `changes` (empty below `--min-sample` changes, always for none). Both are empty
  when the snapshot does not cover the window (`ciGap`), holds no job data at all, or has a run
  without job data with an attempt that started in the window or the day before it (the day of
  its `startedAt`, else the run's `createdAt`; jobs start after their attempt, so a run started
  late the day before can have jobs in the window): an undercount would look like a saving. Text
  prints
  `CI minutes 53.1, per change 53.1 (1 changes)`, `per change -` with why, or
  `not measured: CI minutes (<why>)` (`ciMinutesGap`).
- **Known limits**: a job is counted on the day it started, so one that started on `since` of a
  run created the day before is missing; a run without job data whose jobs start more than a day
  after its attempt (a job waiting for an approval) can leave a later window a partial sum; local
  gate runs (stop hook, pre-push) and self-hosted machines outside Actions are recorded nowhere.
  Orientation from 2026-11-22, run wall-clock
  times rather than job times: p50 5.4 min, p90 14.7 min of workflow time per merged PR, 460 min
  in all.
