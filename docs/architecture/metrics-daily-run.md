# Daily metrics run

This repository's own run, and at the end [the run of another repository](#the-run-of-another-repository),
which the product renders.

`.github/workflows/metrics.yml` (job `metrics`, protected) is PRD K-2's daily update with CSV
export for this repository. Once a day (`cron: "37 5 * * *"`, after `ruleset-drift`) and by hand
(`gh workflow run metrics`) it writes the K-2 CSVs and the levels of `main` and keeps them as the
run's artifact.
Nothing is committed: a daily commit to `main` would need a PR and a merge every day, or a bypass.

- **Only merged code**: triggers `schedule` and `workflow_dispatch` only (scheduled runs come from
  the default branch); the job runs only when `github.ref` is `refs/heads/main` (a run dispatched
  on another branch is skipped), checks out `main` with `fetch-depth: 0` (the metrics read the
  whole first-parent history) and `persist-credentials: false`, installs with
  `pnpm install --frozen-lockfile --ignore-scripts`, and runs every command from that checkout's
  source CLI (`node packages/cli/src/bin.ts metrics …`). Actions pinned by commit SHA, no
  dependency cache, `timeout-minutes: 15`, concurrency group `metrics` without cancelling.
- **Token**: permissions `contents: read`, `actions: read`, `pull-requests: read`, what
  `metrics fetch` needs, nothing that writes. Of the commands, only the fetch step's get the token
  (in its `env`); the CSVs are computed offline afterwards. The actions use it as their default
  input (`actions/checkout` clones with it and does not keep it).
- **Output**: `summary.csv` and `summary.json` (`metrics summary --window 30 --days 30`) and
  `changes.csv` (`metrics changes`, every change up to the run), with `--github` when a snapshot
  exists. The rows end with the last day the snapshot holds completely, which the wrapper below
  writes as the fetch step's output `until`: the day before the snapshot's `fetchedAt`, and never
  later than yesterday. After a fetch today that is yesterday (the run's own day is not over, and
  the run itself is a run of that day without job data, which would empty the CI minutes of every
  window holding it); when a rate limit left an older snapshot, the day before that one was
  fetched, since it holds its own day only up to the fetch and `ciGap` would count the day as
  covered; without a snapshot, yesterday. The CSVs are uploaded as artifact `metrics-<run day>`
  with `retention-days: 90` (the repository's artifact retention setting caps it). Actions keeps
  run records and logs only for a limited time, so these artifacts are the history. A step
  compares the first line of each CSV with its contract header in [Metrics](metrics.md), and checks that
  `summary.json` holds 30 rows, and fails the run on a difference. The owner sees the run under
  Actions → metrics: the job summary shows any rate-limit note and, after the upload, the latest
  row (the 30 days ending with `until`, `metrics summary --window 30`, text); the CSVs are under
  the run's Artifacts.
- **Levels** (#1268): `level.json` (`aletha level --format json`,
  [Maturity levels](maturity-levels.md#aletha-level)) for the day `until` and the commit checked out,
  in the same artifact, and the same judgement as text in the job summary. `aletha level` gets the
  snapshot, so "required checks active" is judged by the checks GitHub says `main` requires, not by
  the workflow files. When the fetch could not read them (a rate limit), `level.json` holds the
  reason as `inForce.requiredChecksUnread` and the text starts a line with `unread:`; the run stays
  green, and the next fetch asks again. The check step refuses a `level.json` that is no document of
  schema 2 or of another day than the last row of `summary.json`.
- **State from day to day**: the snapshot (`$RUNNER_TEMP/metrics/github.json`) is restored with
  `actions/cache/restore` (key `metrics-snapshot-<run id>-<attempt>`, restore key
  `metrics-snapshot-`: the newest entry of `main`'s cache scope) and saved with
  `actions/cache/save` right after the fetch whenever the file exists, also when a later step
  fails. So each fetch reuses the finished runs of the day before and fetches only new jobs
  ([GitHub snapshot](metrics-github-snapshot.md), reuse). The snapshot is not uploaded: it holds no logins, but branch names,
  SHAs and timestamps, which anyone with read access can already list; any workflow run of the
  repository can restore the cache entry. Cold start, and after GitHub evicted the entry (unused
  for 7 days, or the oldest beyond the repository's cache limit): no file, so the fetch starts
  over from `--since`, 60 days back so each of the 30 rows has its whole window.
- **Rate limit**: the fetch step runs `tools/ci/metrics-fetch.mjs -- <fetch command>`, which
  passes the output through and judges it. A complete fetch, and one GitHub's rate limit stopped
  (jobs calls: exit 0 with `rate limit reached: …`; PR list or a runs listing: exit 1 whose first
  line says `rate limit reached after`), keep the step green; the latter print a `::warning::`
  and add a note to the job summary that says what the next run does: fetch the missing jobs,
  fetch the rest of a shortened snapshot, fetch again, or start over when there is no snapshot. A
  stop in a day's listing (more than 1000 runs since `--since`) writes a snapshot of only the
  newest complete days; when the restored one starts earlier and was fetched less than two days
  before, the wrapper puts that one back, so the cache does not trade it for fewer days and the
  next fetch still reuses its jobs; an older one gives way, so repeated stops still move the
  snapshot forward. Columns the snapshot does not cover, or whose runs lack job data, stay empty
  meanwhile. Any other failure, or exit 0 without the `fetched` line, fails the step. The Actions
  token gets 1000 REST requests an hour per repository: a fetch here since 2026-11-17 (about 500
  runs) fits into one run; a cold start once 60 days hold about 4200 runs (70 a day) needs about
  4300 calls, so about five daily runs, after which a daily fetch needs about 140 (5 GraphQL
  pages, 60 day listings, about 70 jobs calls; computed, not measured).
- **Known limit**: that budget is shared with every workflow of the repository. A cold start
  spends the whole hour, so `protected-paths` (REST with the workflow token) can fail on a pull
  request in that hour; re-run it after the reset. #288 adds a call budget to the fetch.
- **Tests**: `tools/ci/metrics-fetch.test.mjs` runs the wrapper around the real CLI against a
  local API stub (complete, rate limit in the jobs calls, in the PR list with and without a
  snapshot, in a day's listing with and without a longer snapshot, 401, exit 0 without its
  `fetched` line); `tools/ci/metrics-workflow.test.mjs` reads the workflow file and
  checks the triggers, both permission blocks, the pinned actions, that the token appears once
  and only in the fetch step's `env`, the checkout, concurrency, time limit, cache keys and the
  artifact, runs the check step's script on good and on wrong files, and runs the compute, check and
  summary steps with the source CLI on a scratch repository with a snapshot that holds required
  checks. The workflow runs only after merge, so these are how a change to it is judged.

## The run of another repository

`aletha metrics workflow --cli "<command line>" [--install "<command>"]` (#1210) prints the workflow a
repository saves as `.github/workflows/aletha-metrics.yml`. `renderMetricsWorkflow({ cli, install })`
in `packages/core/src/metrics-workflow.ts` is pure and shares pins, steps and refusals with
`renderGateWorkflow` ([gate-workflow.md](gate-workflow.md)): a blank input, one with a character
outside printable ASCII or `${{`, and an `--install` that leaves lifecycle scripts on are refused.
`aletha init` prints the command as a next step on a repository with GitHub Actions while the file is
missing; it writes no second workflow by itself.

- **Same safety as here**: triggers `schedule` and `workflow_dispatch` only; the job runs only on the
  default branch (`schedule` never runs elsewhere, a run started by hand elsewhere is skipped);
  `contents: read`, `actions: read`, `pull-requests: read` and nothing that writes; the token in the
  `env` of the fetch step only; actions pinned by the SHAs this repository uses; no `${{ }}` in a
  script.
- **Same result**: 30 daily rows (`summary.csv`, `summary.json` pinned to the CLI's latest schema at
  rendering) and `changes.csv`, one artifact kept 90 days, the latest row in the job summary. The
  rows end the day before the snapshot was fetched.
- **Rate limit**: the wrapper `tools/ci/metrics-fetch.mjs` is this repository's; the product has its
  verdict in the CLI. `metrics fetch --allow-rate-limit` exits 0 when GitHub's rate limit stopped the
  fetch and prints `::warning::metrics fetch stopped at the rate limit: …`; everything else, a stop at
  `--max-calls` among it, fails as before.
  Under the flag a stop also leaves a snapshot at `--out` that reaches further back in place, as the
  wrapper does, unless that one is two or more days old. A repository above 1000 workflow runs in 60
  days can need more than one daily run until its first complete snapshot.
- **Not carried over**: the levels; `aletha level --github <snapshot>` prints them. The rendered run has no header check: the CLI that writes the files is the one
  that defines them.
- **Tests**: `packages/cli/src/metrics/workflow.test.ts` reads the rendering as data with Stage 0's
  workflow reader and has bash parse its scripts; `fetch-rate-limit.test.ts` covers the flag.
