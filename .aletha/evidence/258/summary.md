## Summary

K-2 asks for metrics updated daily with a CSV export. A new workflow `metrics` now runs once a day at 05:37 UTC (and whenever you start it by hand) on `main`, computes the K-2 CSVs from the merged code, and keeps them as a downloadable artifact of the run for 90 days. Nothing is committed to the repository. The run's summary page shows the latest 30-day row (ending yesterday, the last complete day), so you can read the numbers without downloading anything.

## Changes

- New workflow `.github/workflows/metrics.yml`: runs only on the schedule and by hand, only on `main`, and never for a pull request. It may read code, Actions runs and pull requests and write nothing. Of its own commands, only the fetch from GitHub gets the token.
- Each run uploads an artifact named `metrics-` plus the run's date (for example `metrics-2026-11-24`) with `summary.csv`, `summary.json` (30 daily rows, each a 30-day window, the last one ending yesterday) and `changes.csv` (one row per merged change). The CI columns (flake rate, lead time, CI minutes) are filled from a GitHub snapshot.
- The snapshot carries over from day to day in the Actions cache, so each day fetches only what is new. It is not part of the artifact. It holds branch names, commit SHAs and timestamps, no logins.
- If GitHub's hourly request limit stops the fetch, the run stays green. It shows a warning and a note in its summary saying what the next day's run does, and that run carries on. If the stop would leave a snapshot covering fewer days than the cached one, the cached one is kept, unless it is two or more days old. The rows then end the day before the kept snapshot was fetched, so no row counts a day the snapshot holds only in part. Any other fetch error turns the run red.
- The run fails if either CSV does not start with its documented header, or if `summary.json` does not hold its 30 rows.
- Two new test files check all of this without running the workflow. `tools/ci/metrics-fetch.test.mjs` runs the new fetch wrapper around the real CLI against a local fake GitHub API. `tools/ci/metrics-workflow.test.mjs` reads the workflow file and checks its triggers, permissions, pinned actions, token scope, cache and artifact. It also runs the header check on good and on broken files.
- `docs/architecture.md`, section "Metrics", gains a new part "Daily metrics run".

## After merge

- Start the first run by hand:

      gh workflow run metrics --ref main

- Open it: Actions → metrics → the newest run, or in a terminal:

      gh run view "$(gh run list --workflow metrics --limit 1 --json databaseId --jq '.[0].databaseId')"

  A good first run looks like this:
  - The job `metrics` is green after a few minutes.
  - The step "Fetch the GitHub snapshot" prints a `fetched … merged PRs and … workflow runs` line, a few hundred API calls, and `metrics-fetch: complete`, with no `rate limit reached` line.
  - The run's Summary starts with "K-2 metrics of main at" and shows flake rate, lead time and CI minutes filled in.
  - Under Artifacts there is one `metrics-` artifact with the three files.
- Compare the numbers with #22's measurements for 2026-11-22: revert rate 0, evidence share about 0.99, flake rate about 0.5 %, lead time p50 about 0.8 h and p90 about 8.8 h. Download the artifact and read the `2026-11-22` row of `summary.csv`. That row counts the whole day: it has 77 changes against the 71 that #22 counted partway through the day (measured on this branch), so the rates should be close but not identical.

      gh run download "$(gh run list --workflow metrics --limit 1 --json databaseId --jq '.[0].databaseId')" --dir metrics-artifact

- If the fetch step shows the warning `metrics fetch stopped at the rate limit`, the run is still fine. The next day's run continues, and it may take a few days until every CI-minutes cell is filled.

## Risks and deviations

- The top-level `permissions:` is `contents: read` and not `{}`. The repo's own pin check (`gate:actions-pinned`) rejects the `{}` form. The job itself has exactly the three read permissions.
- The rows end yesterday, not today. The fetch step reports the last day the snapshot holds completely, and the CSV commands use it as `--until`. The ticket asked for the default, today. But today is not over yet, and the running workflow itself counts as a run of today without job data. Because of that, today's CI minutes would always be empty in exactly the row the summary page shows.
- The cache key also contains the run attempt (`metrics-snapshot-` plus run id and attempt), so a re-run attempt can save its snapshot too.
- I added a fetch wrapper `tools/ci/metrics-fetch.mjs` and `summary.json` in the artifact. Both are in the ticket, which I tightened before start. The rule that keeps the longer snapshot came from the review.
- Known limit: GitHub gives the workflow token 1000 API requests an hour, shared by every workflow in this repository. The bad case is a run with no cached snapshot while 60 days hold more runs than that. This happens on the first run once the repo has about two weeks of runs, or after the cache was cleared (GitHub drops an entry nobody used for 7 days). Such a run uses up the whole hour, and in that hour `protected-paths` can fail on a pull request: re-run it after the hour. Follow-up #288 adds a call budget to the fetch. Today's first run needs a few hundred requests and fits.
- The artifact is kept for 90 days only if the repository's artifact retention setting allows 90 days (Settings → Actions → General → Artifact and log retention).
- The CI's workflow lint runs zizmor only. I also ran actionlint 1.7.12 with shellcheck locally on the new file: no findings.

## Untested until merge

- The workflow itself: scheduled and hand-started runs use the copy on `main`, so its first real run happens after merge. Not yet proven: the live API calls with the workflow token, the cache restore and save, the artifact upload, and the job summary on GitHub. Tested before merge: the compute, check and job-summary steps' bash ran locally on this repo without a snapshot. The fetch wrapper and the file's properties are covered by the tests above.
