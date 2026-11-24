# Flake rate

`--github <file>` on `metrics changes` and `metrics summary` (core:
`packages/core/src/metrics-ci.ts`, pure; reading and checking the file:
`packages/cli/src/metrics/snapshot.ts`). PRD: re-runs that turn green without a code change,
divided by all runs; above 2 % it blocks promotion (level 2, [Maturity levels](maturity-levels.md)).

- **Reading**: the file (a path from the working directory) is parsed by `parseGithubSnapshot`
  before git is read. A missing or unreadable file, invalid JSON or a schema violation exits 1
  with nothing on stdout (a violation: one line per problem, key path first). A snapshot whose
  `repo` differs from the GitHub repository of the `origin` remote (compared case-insensitively)
  exits 1 naming both; without such a remote it is accepted. Text output starts with
  `github snapshot: <repo> from <since>, fetched <fetchedAt>` (plus
  `; not compared: no GitHub origin remote`). Offline: the command never calls GitHub.
- **Counted attempt**: an attempt with conclusion `success` or `failure` of a run whose `event`
  is `push`, `pull_request` or `merge_group` (`CI_EVENTS`). Cancelled, skipped, timed-out and
  unfinished attempts are not counted; `pull_request_target` runs are left out (they run the base
  branch's workflow; here `protected-paths`, red by design whenever a PR touches a protected
  path), and so are `schedule`, `workflow_dispatch` and the like (they belong to no change).
  Since #357 a push to `main` runs only the static `gate` job of `gate.yml`, and `audit` runs in
  its own path-filtered workflow: a flaky test or proof shows only in pull-request attempts, and
  a push attempt, still counted, can flake only in the static checks. The sample of flake-prone
  attempts gets smaller (on 2026-11-23, 84 of the 126 successful `gate.yml` attempts ran the
  tests), not the count of attempts.
- **Flaky attempt**: the counted attempts of the runs with the same `workflow`, `event` and
  `headSha` are put in the order they ran (run `createdAt`, run `id`, attempt number); a
  `success` right after a `failure` in that order is flaky: a re-run attempt of the run, or a
  later run of the same commit. Uncounted attempts in between are skipped, so failure, cancelled,
  success is one flake; failure, success, success is one, not two.
- **Day** of an attempt: the UTC day of its `startedAt`, the run's `createdAt` when null.
- **Summary**: `ci_runs` = counted attempts in the window, `ci_flaky_runs` = the flaky ones,
  `flake_rate` = `ci_flaky_runs / ci_runs` (four decimals; empty below `--min-sample` counted
  attempts, always for none). A window that starts before the snapshot's `since` or ends after
  the UTC day of its `fetchedAt` leaves all three empty, and the text says
  `not measured: flake rate (the snapshot starts <since>)` or `(the snapshot ends <day>)`. Text
  prints `flake rate 0.2857 (2 of 7 CI attempts)` or `-` with why.
- **Changes**: a change's PR is the snapshot PR whose `mergeCommit` is its commit, else the one
  whose `number` is its `pr` (`pullOfChange`). Its runs are those on the PR's `headRefName`
  created from the PR's `createdAt` to its `mergedAt`, both included (`pullRuns`): GitHub empties
  a run's `pull_requests` once the branch is deleted, so branch and time are the link, and the
  window keeps out runs of an earlier PR from a reused branch; push runs on `main` after the
  merge (`headSha` = `mergeCommit`) are not among them. `ci_runs` and `ci_flaky_runs` count their
  counted and flaky attempts; a change without a PR, or whose PR was created before the
  snapshot's `since` (its early runs are missing; `pullCovered`), stays empty. Text appends
  `ci_runs=<n> ci_flaky_runs=<n>` (`-` when empty) to each line.
- **Known limits**: a failure nobody re-runs is no flake by this definition (a red run fixed by a
  new commit is invisible), nor is a flaky test that passed the first time; a flake whose failed
  attempt lies before the snapshot's `since` is missed; local gate runs (stop hook, pre-push) are
  recorded nowhere, so only CI flakes count.
- **For lead time and CI minutes**: `ciData` digests a snapshot once; `pullOfChange`, `pullRuns`
  and `pullCovered` are the matching every per-change number uses, and `ciGap` the coverage rule
  of every summary window.
