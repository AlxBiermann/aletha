---
covers:
  - "packages/core/src/metrics-summary*"
  - "packages/core/src/metrics-baseline*"
  - "packages/core/src/metrics.ts"
  - "packages/core/src/metrics-ci*"
  - "packages/core/src/metrics-lead-time*"
  - "packages/cli/src/metrics/summary*"
  - "packages/cli/src/testing/metrics-history.ts"
  - "packages/cli/src/metrics/baseline.ts"
  - "packages/cli/src/metrics/snapshot.ts"
  - "packages/cli/src/metrics/index.ts"
  - "packages/cli/src/metrics/git.ts"
  - "fixtures/metrics/history/**"
  - "fixtures/metrics/github/**"
  - "fixtures/metrics/usage/**"
  - "packages/core/src/metrics-tokens*"
  - "packages/core/src/metrics-rounds*"
  - "packages/core/src/metrics-reverts*"
  - "packages/core/src/metrics-trust*"
  - "packages/core/src/metrics-corrections*"
  - "packages/cli/src/metrics/corrections*"
  - "fixtures/metrics/rounds/**"
last_verified: 2026-12-22
status: verified
---

# metrics summary

## Sub-features

- `aletha metrics summary [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--days <n>] [--min-sample <n>] [--github <file>] [--format text|csv|json] [--schema <n>]`
  aggregates the per-change rows of `aletha metrics changes` (same `--ref`, default `main`) into
  one row per UTC day, oldest first, ending with `--until` (default today in UTC). Defaults:
  window 30, days 1, min-sample 1, format text. Offline: git, plus the `--github` file.
- Every day of the range has its row, also a day without merges. The row for day `D` covers the
  changes whose `merged_at` lies from `D − window + 1` 00:00:00Z to `D` 23:59:59Z, both included;
  a change merged after `D` never counts for `D`.
- `changes` counts `kind` `change` in the window. `reverted`: those of them that stand reverted
  at the end of `D` (a revert merged on or before `D` that is not itself reverted by then), so a
  revert merged after `D` does not count for `D` and a re-land after `D` does not undo it.
  `reverts_unresolved`: unresolved reverts merged in the window. `evidence_changes` and
  `media_evidence_changes` count evidence `yes` and media evidence `yes`.
- Rates (`revert_rate`, `evidence_share`, `media_evidence_share`) are the count over `changes`,
  rounded half up to four decimals from the exact fraction; empty when `changes` is below
  `--min-sample` (always for no changes), never `0`.
- `csv` prints the contract header
  `date,window_days,changes,reverted,reverts_unresolved,revert_rate,evidence_changes,evidence_share,media_evidence_changes,media_evidence_share,ci_runs,ci_flaky_runs,flake_rate,lead_time_n,lead_time_p50_hours,lead_time_p90_hours,ci_minutes,ci_minutes_per_change,tokens_per_change,token_changes,cost_per_change_usd,rounds_changes,break_changes,break_rate,red_rounds_per_change,baseline_violations,trust_changes,trust_sample,trust_rate,classes_enforced,enforce_days_p50`
  and one RFC 4180 row per day (LF line ends); the columns from `ci_runs` to
  `ci_minutes_per_change` stay empty: not measured, except the flake-rate, lead-time and
  CI-minutes groups with `--github`; so do the three trust columns.
- The token columns come from git (#636): `token_changes`, the window's changes whose passing
  bundles supply session totals or newly measured advisory calls, including reported zeros.
  Calls count on their first eligible change across the full history, not once per window.
  Unknown calls alone do not count towards the sample; they mark the text incomplete or
  unmeasured. Replay-only windows say the calls were already counted. Any new advisory call in
  the window, even local or unknown, rules out USD.
  `tokens_per_change`, their token sum over their number rounded to a whole number;
  `cost_per_change_usd`, their cost over their number with four decimals, empty when one of them
  has no cost. Both per-change columns are empty below `--min-sample` changes with tokens. Text
  prints `tokens per change 201, cost per change 0.4000 USD (2 of 3 changes)` (no cost part
  without one), `tokens per change -` with why, or
  `not measured: tokens (no change in the window has a valid usage file in a passing bundle)`.
- The break-rate columns come from git too (#868), from the rounds that `metrics changes` gives
  each change (#864: the rounds files, `rounds.jsonl`, of its passing bundles; no second read):
  `rounds_changes`, the window's changes with rounds; `break_changes`, those of them with a red
  test run (`test_red_runs` ≥ 1); `break_rate`, `break_changes` over `rounds_changes`, four
  decimals half up; `red_rounds_per_change`, their red stop rounds over `rounds_changes`, two
  decimals half up. All four are empty (never `0`) when no change has rounds data, and both rates
  below `--min-sample` changes with it. Text
  prints, right after the flake-rate line (a red test run can be a flake),
  `break rate 0.5000 (1 of 2 changes with a red test run), red stop rounds per change 1.00`,
  `break rate -, red stop rounds per change - (2 of 3 changes with rounds data: below the minimum sample of 3 changes)`,
  or `not measured: break rate (no change in the window has a valid rounds file in a passing bundle)`.
- `baseline_violations` sums the counts of every file and rule in `.aletha/baseline.json`
  (baseline schema 1 or 2) at the last first-parent commit through `D` 23:59:59Z by committer
  date. The value carries forward independently of `--window` and `--min-sample`. Empty counts
  give `0`; no commit or a missing, removed, invalid or over-16-MiB baseline gives an empty cell.
  After tokens the text reads `baseline violations 5` or
  `not measured: baseline violations (no readable .aletha/baseline.json at the last change on or before <D>)`.
- The correction columns come from the history of `.aletha/corrections.jsonl` (#1212):
  `classes_enforced`, the classes whose first `gate:`, `ci:` or `hook:` rule landed in the window, and
  `enforce_days_p50`, the nearest-rank median of the days from each one's second distinct occurrence
  (its `date`) to that commit, one decimal; both empty without one. Text:
  `days to a check p50 3.5 (1 correction class enforced in the window)` or `not measured: …`, then the
  classes that have no check for more than 7 days by name, those with a prose rule apart:
  `; 1 class waiting for more than 7 days: slow-poll`. A day whose last queue version is missing or
  invalid is not measured and says so.
- `--github` also fills the trust quota (#1211), the PRD's North Star: `trust_sample`, the window's
  merged pull requests at least 14 days old on `D`; `trust_changes`, those without a human approval of
  kind `diff` before the merge, not merged by a person without any approval, and without a standing
  revert up to day 14; `trust_rate`, four decimals, empty below `--min-sample`. Text:
  `trust quota 0.5000 (2 of 4 pull requests at least 14 days old, without a diff review or a revert within 14 days)`,
  `-` with why, or `not measured: trust quota (the snapshot holds no reviews; fetch it again)` for one
  written before reviews were fetched. Rules: `docs/architecture/metrics.md`, "Trust quota".
- `--github <file>`, a snapshot of `aletha metrics fetch` checked before git, fills `ci_runs`
  (counted CI attempts whose day is in the window), `ci_flaky_runs` and `flake_rate`
  (`ci_flaky_runs / ci_runs`, four decimals, empty below `--min-sample` attempts and for none);
  definitions in `docs/architecture/metrics-flake-rate.md`. A window that starts before the
  snapshot's `since` or ends after the UTC day of its `fetchedAt` leaves all three empty. Text
  starts with `github snapshot: <repo> from <since>, fetched <fetchedAt>` (plus
  `; not compared: no GitHub origin remote`) and prints `flake rate 0.2857 (2 of 7 CI attempts)`,
  `-` with why, or `not measured: flake rate (the snapshot starts <since>)` /
  `(the snapshot ends <day>)`. Without `--github` the output is byte for byte as before.
- `--github` also fills `lead_time_n` (the window's changes, by the UTC day of `merged_at`, with
  a lead time as `metrics changes --github` gives it), `lead_time_p50_hours` and
  `lead_time_p90_hours`: nearest-rank percentiles (the value at rank ⌈p·n/100⌉ of the sorted lead
  times, never a mean of two), one decimal, empty when `lead_time_n` is below `--min-sample`
  (always for 0). The same coverage rule as the flake rate leaves all three empty. Text prints
  `lead time p50 16.2 h, p90 21.5 h (2 of 3 changes)` (changes with a lead time of all changes),
  `-` with why (below the minimum sample, no changes in the window, or no change in the window has
  a lead time), or `not measured: lead time (the snapshot starts <since>)` /
  `(the snapshot ends <day>)`.
- `--github` also fills `ci_minutes`: the runner minutes of every job of the snapshot that
  started in the window (by the UTC day of its `startedAt`), whatever its branch, event or
  workflow, so unmerged PRs, the push runs on `main` and scheduled runs count too; each job's
  `completedAt − startedAt` in whole seconds, summed, rounded half up to one decimal. And
  `ci_minutes_per_change` = `ci_minutes / changes`, the compute of the window per merged change,
  one decimal, empty below `--min-sample` changes (always for none). Both stay empty when the
  window is not covered (as the flake rate), when the snapshot holds no job data at all, and when
  a run without job data (unfinished, or not fetched before a rate limit) has an attempt that
  started in the window or the day before it (its jobs could fall into the window): an undercount
  would look like a saving. Text prints `CI minutes 53.1, per change 53.1 (1 changes)`,
  `per change -` with why, or `not measured: CI minutes (<why>)` (`the snapshot starts <since>`,
  `the snapshot ends <day>`, `1 run without job data started in the window or the day before`, or
  the snapshot holds no job data).
- `json` prints `{"schema": <n>, "ref": "<full sha>", "min_sample": <n>, "rows": [...]}` with
  two-space indent; each row has the columns of its schema as keys in CSV order, numbers as
  numbers, `null` for an empty cell.
- JSON schemas (`SUMMARY_SCHEMAS` in `packages/core/src/metrics-summary.ts`, #883): schema 1 rows
  hold `date` through `tokens_per_change` (19 columns, the shape before #645), schema 2 rows 21,
  adding `token_changes` and `cost_per_change_usd`, schema 3 rows 25, adding
  `rounds_changes`, `break_changes`, `break_rate` and `red_rounds_per_change` (#868), and
  schema 4 rows 26, adding `baseline_violations` (#885), schema 5 rows 29, adding the trust
  columns (#1211), schema 6 rows all 31, adding the correction columns (#1212). Without `--schema`
  the JSON is the latest (6); `--format json --schema <n>` writes `"schema": <n>` and only that schema's
  columns, with the same values. Each column appended to the CSV contract gets a new schema
  number: a test in `metrics-summary.test.ts` fails, naming `SUMMARY_SCHEMAS`, until it has one.
  The CSV header has no schema. The daily metrics run (`.github/workflows/metrics.yml`) pins
  `--schema 6`.
- `text` prints a block per day: `<date>: <w> days, <first> to <date>`, the changes, each rate
  with its fraction (`revert rate 0.0000 (0 of 71)`; an empty rate as `-` with the reason: no
  changes in the window, or below the minimum sample), the unresolved reverts, and one
  `not measured:` line per empty group (flake rate, lead time, CI minutes: needs a GitHub
  snapshot), the break-rate line right after the flake-rate one, then tokens, baseline violations, the trust quota and
  the days to a check.
- Text, CSV and JSON render the same computed rows. `readSummary` in
  `packages/cli/src/metrics/summary.ts` returns those rows; the module entry exports it, with
  `MetricsFailure`, the two readers of a commit's tree in `git.ts` (`readTreeFiles`,
  `readTreeTexts`) and their bounds `TREE_TEXT_BOUNDS` (since #611), for `aletha level`
  (`level.md`), which judges the row of `--until` and the
  files of the commit against the level table. `gate:dead-code` rejects a re-export nothing
  reads (#114).
- Refusals, exit 1 with nothing on stdout, options checked before git is read: `--until` not a
  real date from 1970-01-01 on, `--window` or `--days` not a whole number from 1 to 3660,
  `--min-sample` not a whole number from 1 to 9007199254740991 (each message names the option and the value),
  an unknown `--format`, a `--schema` not in `SUMMARY_SCHEMAS`
  (`--schema 7: supported 1, 2, 3, 4, 5, 6; omit --schema for the latest (6)`) or with a format other than
  `json` (`--schema applies to --format json only`); then the `--github` file: missing, not JSON, breaking the snapshot
  schema (one line per problem, key path first, `nothing computed`), or of another repository
  than the `origin` remote on GitHub (naming both); then the refusals of `metrics changes` with
  the prefix `metrics summary:` (outside a git repository, shallow or partial clone, unknown ref).

## How to get to it (user POV)

In any full clone, `aletha metrics summary` prints today's 30-day numbers of `main`;
`aletha metrics summary --days 30 --format csv > summary.csv` gives the last 30 days, one row
each, for a spreadsheet; `--until 2026-11-22` pins the last day so the output does not change
with the clock; `--format json` is for scripts. During development the command is
`node packages/cli/src/bin.ts metrics summary …`. `aletha metrics --help` lists it with its
siblings `changes`, `hotspots` (`metrics-hotspots.md`, which takes this command's window and its
`addDays`) and `fetch` (the only one that goes online: `metrics-fetch.md`). After a
`fetch --since <day>`, `aletha metrics summary --github .aletha/.cache/metrics/github.json`
adds the flake rate, the lead time and the CI minutes for every window that starts on or after
that day: with a recent `--since`, pass a shorter `--window` (for example `--window 7`), else the
default 30-day window says `not measured: flake rate (the snapshot starts <day>)` and the same for
lead time and CI minutes.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs metrics-summary`. It first drives
trust and corrections in a temp repo of its own with a copy of `fixtures/metrics/github/reviews.json`:
`#1` merged by a bot, `#2` on a diff approval, `#3` and `#4` on evidence approvals, reverted on day 14
and on day 15, and a queue with a class whose check lands 3.5 days after its second occurrence, one
that waits and one with a prose rule. It asserts `trust quota 0.5000 (2 of 4 …)`, the
`days to a check` line with both classes named, the last five CSV cells with and without the
snapshot, and `trust quota -` at `--min-sample 5`. Then it drives tokens in another temp repo: two changes on 11-02 whose passing bundles (`fixtures/metrics/history/1/`
and `/4/`) each hold a copy of `fixtures/metrics/usage/usage.jsonl`. It asserts the CSV row with
`9565,2,0.2110` before the four empty break-rate cells and, with `--min-sample 3`, the line
`tokens per change - (2 of 2 changes: below the minimum sample of 3 changes)`. On 11-03 PR #41
updates ticket 1's bundle, adding `fixtures/metrics/usage/advisory.jsonl` to the sessions: the
one-day CSV row has `9579,1,` (two new calls, one replay, no USD). Then, in another temp repo,
the break rate: on 11-02 `feat: 1 (#1)` whose passing bundle holds
`fixtures/metrics/rounds/rounds.jsonl` (2 red stop rounds, 2 red test runs), `feat: 4 (#4)` with
`green.jsonl` (0 and 0) and `feat: c (#3)` without a bundle; on 11-03 `feat: d (#1)` modifies
bundle 1, its record and its rounds file, now `invalid.jsonl`: the change keeps its evidence, but
the invalid file counts as no rounds. The baseline in `c` has counts 3 and 2; `d` replaces it
with invalid JSON. It asserts the CSV of 11-02 ending `,2,1,0.5000,1.00,5` (rates over the 2
changes with rounds, not 3; 5 baseline violations) and of 11-03 with evidence 1 and all five
cells empty, and the text of 11-02 with `baseline violations 5` after tokens and the break-rate
line after the flake-rate one, at `--min-sample 1` and,
as `-` with `2 of 3 changes with rounds data`, at 3. In a separate repo with `log.showRoot=false`,
it checks three days of CSV: 7 violations from the root tree, an empty cell when a symlink replaces
the baseline, then 0 when a regular file returns with empty counts.

Then it makes an empty temp repo and commits, with fixed dates and identity, a root;
`feat: a (#1)` on 11-02 with the passing
bundle `fixtures/metrics/history/1/`; `feat: b (#4)` on 11-03 with
`fixtures/metrics/history/4/` (a `screenshot` artifact); `feat: c (#3)` at 11-03 23:59:59Z
without a bundle; a `git revert` of it at 11-05 00:00:00Z; an unresolved `Revert "feat: z"` on
11-06; and the revert of the revert (re-land of c) on 11-07. It asserts the whole CSV of
`--until 2026-11-08 --window 5 --days 5` (c reverted on 11-05 and 11-06 only; the unresolved
revert from 11-06; empty rates on 11-08), the text of two days with `--min-sample 3` met, the
text of a one-day window below `--min-sample 3`, the whole JSON of 11-03 (schema 6), the same
day with `--schema 1` (the 19 columns up to `tokens_per_change`), the refusals of `--schema 7` and
of `--schema 1 --format csv`, and the refusals of
`--days 0` and `--until 2026-02-30`. Then, with `--window 2` and a copy of
`fixtures/metrics/github/snapshot.json` (since 11-01, fetched 11-05): the whole CSV of 11-01 to
11-06 (empty on 11-01, before `since`; 7 attempts, 2 flaky on 11-02; 6, 1 on 11-03; 2, 0 on
11-04; 0, 0 and an empty rate on 11-05; empty on 11-06, after the fetch day; lead times 1 with
p50 and p90 21.5 on 11-02, 2 with p50 16.2 and p90 21.5 on 11-03 (nearest rank: the lower of two
for p50), 1 with 16.2 on 11-04, 0 and empty percentiles on 11-05; CI minutes 53.1 and 53.1 per
change on 11-02 (3183 s of jobs on 11-01 and 11-02, the push run on `main`, the `schedule` run
and the `pull_request_target` job included), empty on 11-03, 11-04 and 11-05 (the unfinished run
of 11-03 has no jobs)), the text of 11-01 and 11-02 with the snapshot line, the text of 11-04 to
11-06 with `--min-sample 3` (one lead time below it;
`not measured: CI minutes (1 run without job data started in the window or the day before)`), the
JSON of 11-02, the
same snapshot with every `jobs` key removed (CSV with empty CI-minutes cells and the text saying
the snapshot holds no job data), and the refusal of the snapshot once `origin` is
`acme/gadgets`. The snapshot holds a run re-run from failure to success, a later passing run
after a failed run of the same commit, a cancelled attempt, a `pull_request_target` and a
`schedule` failure (left out of the flake rate), a failure on a branch of no merged PR, an
attempt without `startedAt` and an unfinished one; `feat: b (#4)`'s PR has no first commit, so
it has no lead time.

## Gotchas

- The trust quota needs changes at least 14 days old: a 30-day window judges its first 16 days, and a
  window of 14 days or fewer has no sample. A `<!-- aletha:evidence-review -->` approval is the
  reviewer's word that they did not read the diff.
- `enforce_days_p50` is empty in most windows of a young queue; read the classes named beside it.
- The shallow-clone refusal depends on how the clone was made: Git honors `--depth` for a
  `file://` URL but ignores it for a plain local path.
- `--until` defaults to today in UTC, so the output changes with the clock: proofs and CI pin
  `--until` and `--ref` to a commit.
- The window is in UTC days, not hours: a change at 23:59:59Z belongs to its day, and one at
  00:00:00Z of `D + 1` to the next.
- A revert counts from the day it merged, judged with the history up to that day: a revert of a
  revert re-lands the change only from the re-land's day on, unlike `metrics changes`, which
  shows the final state of the whole history.
- An empty rate means "not enough data" (no changes or fewer than `--min-sample`), never zero; a
  CSV reader must not treat an empty cell as 0.
- Every `--days` row recomputes its window from the whole history; `--window 3660 --days 3660`
  on this repo takes about 1.5 s, most of it reading git.
- The flake rate counts only re-runs that turn green: a red run fixed by a new commit, a flaky
  test that passed the first time, and local gate runs (stop hook, pre-push) are invisible to
  it. A flake whose failed attempt lies before the snapshot's `since` is missed.
- `--github` does not fetch: the numbers are as fresh as the file, and days after its fetch day
  stay empty rather than zero.
- Lead time is from the PR's first commit (author date, set by the client and kept by a rebase)
  to the merge, by the merge day: a branch built on an old commit looks older than it is, and the
  time a ticket waits in the backlog is not lead time. p90 of a small window is its largest value
  or close to it; set `--min-sample` before reading trends.
- `ci_minutes` is runner time, not billed minutes: GitHub bills private repositories per job
  rounded up to the whole minute and weighted by the runner's OS; the jobs listing carries no
  billed figure, so billed minutes are not available from this data. Cost per merged PR is
  "tokens plus compute" in the PRD: `ci_minutes_per_change` is the compute part,
  `tokens_per_change` and `cost_per_change_usd` the token part, as far as usage files reached the
  merged bundles (`docs/architecture/usage.md`, #640).
- A job is counted on the day it started, so a job that started before the snapshot's `since`
  (of a run created the day before) is missing from the first window the snapshot covers. A run
  without job data blocks every window that holds its attempt's day and the window that starts
  the day after; one whose jobs start even later (a job waiting for an approval) is a known gap.
- `evidence_changes` counts each change once with its own bundle, read under every root of
  `EVIDENCE_ROOTS` like `metrics changes` (#448): merges from before an evidence root moved keep
  their evidence, and the commit that moved the root does not take it.
- A snapshot that `metrics fetch --max-calls` (#560) stopped in the jobs calls holds runs without
  job data, like one a rate limit stopped: the CI minutes of the windows they touch stay empty with
  `<n> runs without job data …`, and the next fetch into the same file fills them in. One stopped
  in the listings starts later (`since`), as named in the `github snapshot` line.
- #1229 only added exports to `packages/cli/src/metrics/index.ts` and the repository's name to a read
  snapshot, both for the cockpit. The summary is unchanged.
- `packages/cli/src/metrics/index.ts` also exports `runFetch` for the button in `aletha cockpit serve`, so
  a change there drifts this map too.
- #1231 only added the export `readHotspots` to `packages/cli/src/metrics/index.ts`, for `ratchet packets`.
