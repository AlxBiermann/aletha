## Summary

Ticket #257 asked for the compute part of "cost per merged PR": how many minutes of CI runner time each merged change and each day used, read from GitHub's Actions jobs. `trellis metrics fetch` now also records the jobs of every finished run, reuses finished runs from the snapshot it wrote before, and stops cleanly at GitHub's rate limit. `metrics changes --github` fills `ci_minutes`, and `metrics summary --github` fills `ci_minutes` and `ci_minutes_per_change`. These are runner minutes (job start to job end), not GitHub's billed minutes; tokens stay unmeasured (#256).

## Changes

- `metrics fetch` asks for the jobs of every finished run (one API call per run) and stores them as an optional `jobs` list on each attempt; snapshots written before still read.
- Fetching into the same file again reuses every run that was finished there with jobs, so a daily fetch pays only for new runs; the output says `reused <n> runs`.
- A rate limit while asking for jobs does not fail the fetch: it writes what it has, prints `rate limit reached: <n> runs without jobs; fetch again after <time>` and exits 0; the next fetch continues where it stopped. A rate limit on the PR or run lists still exits 1.
- `metrics changes --github`: `ci_minutes` per change is the runner time of every job of its PR's runs, every workflow included; it stays empty when one of those runs has no job data, never a partial sum.
- `metrics summary --github`: `ci_minutes` sums every job that started in the window, whatever its branch, and `ci_minutes_per_change` divides it by the merged changes; both stay empty when a run without job data started in the window or the day before.
- The text output says why minutes are missing (snapshot without job data, a run without jobs, window outside the snapshot) and ends with `not measured: tokens (no data source; see #256)`.

## After merge

none

## Risks and deviations

- A change's minutes do not include the push run on `main` after its merge: the ticket matches a change's runs as #253 does, and that run checks `main`, not the PR. It counts in the daily `ci_minutes`.
- A run still in progress when the snapshot is fetched has no jobs yet, so the per-change value of its PR and every daily window containing its day (or starting the day after) stay empty until the next fetch.
- Any error of a jobs call other than a rate limit (a GitHub server error, a run deleted after it was listed) makes the whole fetch exit 1 without writing, as every other call of `metrics fetch` does; the calls made up to then are spent.
- The snapshot schema stays 1 with an optional key, as the ticket asked; an older trellis build refuses a snapshot that has jobs (the parser is strict), it never misreads one.
- For this repository a first fetch over 30 days needs about 2150 API calls (computed from about 70 runs a day, not measured), so with the Actions token it takes three runs of the command an hour apart; a daily fetch afterwards about 110.
- Before start I added `packages/core/src/github-snapshot-api.ts` and three test files to the ticket's Scope. After start I sharpened the output patterns of P1, P2 and P3 so they match measured values, not the CSV header or a word every run prints.

## Untested until merge

- The real GitHub jobs endpoint and its rate-limit headers: every proof uses a local stub server or a stub `fetch`, without a token or network.
- Whether GitHub lists a job that a "re-run failed jobs" attempt took over again under the new attempt: the fetch keeps a job with the same name, start and end only once either way, so it is never counted twice.
