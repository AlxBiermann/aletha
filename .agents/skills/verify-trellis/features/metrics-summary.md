---
covers:
  - "packages/core/src/metrics-summary*"
  - "packages/core/src/metrics.ts"
  - "packages/core/src/metrics-ci*"
  - "packages/core/src/metrics-lead-time*"
  - "packages/cli/src/metrics/summary*"
  - "packages/cli/src/metrics/snapshot.ts"
  - "packages/cli/src/metrics/index.ts"
  - "packages/cli/src/metrics/git.ts"
  - "fixtures/metrics/history/**"
  - "fixtures/metrics/github/**"
last_verified: 2026-11-23
status: verified
---

# metrics summary

## Sub-features

- `trellis metrics summary [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--days <n>] [--min-sample <n>] [--github <file>] [--format text|csv|json]`
  aggregates the per-change rows of `trellis metrics changes` (same `--ref`, default `main`) into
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
  `date,window_days,changes,reverted,reverts_unresolved,revert_rate,evidence_changes,evidence_share,media_evidence_changes,media_evidence_share,ci_runs,ci_flaky_runs,flake_rate,lead_time_n,lead_time_p50_hours,lead_time_p90_hours,ci_minutes,ci_minutes_per_change,tokens_per_change`
  and one RFC 4180 row per day (LF line ends); the columns from `ci_runs` on stay empty: not
  measured, except the flake-rate and lead-time groups with `--github`.
- `--github <file>`, a snapshot of `trellis metrics fetch` checked before git, fills `ci_runs`
  (counted CI attempts whose day is in the window), `ci_flaky_runs` and `flake_rate`
  (`ci_flaky_runs / ci_runs`, four decimals, empty below `--min-sample` attempts and for none);
  definitions in `docs/architecture.md`, "Flake rate". A window that starts before the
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
- `json` prints `{"schema": 1, "ref": "<full sha>", "min_sample": <n>, "rows": [...]}` with two-space
  indent; each row has the CSV columns as keys in CSV order, numbers as numbers, `null` for an
  empty cell.
- `text` prints a block per day: `<date>: <w> days, <first> to <date>`, the changes, each rate
  with its fraction (`revert rate 0.0000 (0 of 71)`; an empty rate as `-` with the reason: no
  changes in the window, or below the minimum sample), the unresolved reverts, and one
  `not measured:` line per empty group (flake rate, lead time, CI minutes: needs a GitHub
  snapshot; tokens per change: no data source).
- Text, CSV and JSON render the same computed rows. `readSummary` from
  `packages/cli/src/metrics/index.ts` returns those rows to other modules (`trellis level`).
- Refusals, exit 1 with nothing on stdout, options checked before git is read: `--until` not a
  real date from 1970-01-01 on, `--window` or `--days` not a whole number from 1 to 3660,
  `--min-sample` not a whole number from 1 to 9007199254740991 (each message names the option and the value),
  an unknown `--format`; then the `--github` file: missing, not JSON, breaking the snapshot
  schema (one line per problem, key path first, `nothing computed`), or of another repository
  than the `origin` remote on GitHub (naming both); then the refusals of `metrics changes` with
  the prefix `metrics summary:` (outside a git repository, shallow or partial clone, unknown ref).

## How to get to it (user POV)

In any full clone, `trellis metrics summary` prints today's 30-day numbers of `main`;
`trellis metrics summary --days 30 --format csv > summary.csv` gives the last 30 days, one row
each, for a spreadsheet; `--until 2026-11-22` pins the last day so the output does not change
with the clock; `--format json` is for scripts. During development the command is
`node packages/cli/src/bin.ts metrics summary …`. `trellis metrics --help` lists it with its
siblings `changes` and `fetch` (the only one that goes online: `metrics-fetch.md`). After a
`fetch --since <day>`, `trellis metrics summary --github .trellis/.cache/metrics/github.json`
adds the flake rate and the lead time for every window that starts on or after that day: with a
recent `--since`, pass a shorter `--window` (for example `--window 7`), else the default 30-day
window says `not measured: flake rate (the snapshot starts <day>)` and the same for lead time.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs metrics-summary`. It makes an empty temp
repo and commits, with fixed dates and identity, a root; `feat: a (#1)` on 11-02 with the passing
bundle `fixtures/metrics/history/1/`; `feat: b (#4)` on 11-03 with
`fixtures/metrics/history/4/` (a `screenshot` artifact); `feat: c (#3)` at 11-03 23:59:59Z
without a bundle; a `git revert` of it at 11-05 00:00:00Z; an unresolved `Revert "feat: z"` on
11-06; and the revert of the revert (re-land of c) on 11-07. It asserts the whole CSV of
`--until 2026-11-08 --window 5 --days 5` (c reverted on 11-05 and 11-06 only; the unresolved
revert from 11-06; empty rates on 11-08), the text of two days with `--min-sample 3` met, the
text of a one-day window below `--min-sample 3`, the whole JSON of 11-03, and the refusals of
`--days 0` and `--until 2026-02-30`. Then, with `--window 2` and a copy of
`fixtures/metrics/github/snapshot.json` (since 11-01, fetched 11-05): the whole CSV of 11-01 to
11-06 (empty on 11-01, before `since`; 7 attempts, 2 flaky on 11-02; 6, 1 on 11-03; 2, 0 on
11-04; 0, 0 and an empty rate on 11-05; empty on 11-06, after the fetch day; lead times 1 with
p50 and p90 21.5 on 11-02, 2 with p50 16.2 and p90 21.5 on 11-03 (nearest rank: the lower of two
for p50), 1 with 16.2 on 11-04, 0 and empty percentiles on 11-05), the text of 11-01 and 11-02
with the snapshot line, the text of 11-04 to 11-06 with `--min-sample 3` (one lead time below
it), the JSON of 11-02, and the refusal of the snapshot once `origin` is `acme/gadgets`. The
snapshot holds a run re-run from failure to success, a later passing run after a failed run of
the same commit, a cancelled attempt, a `pull_request_target` and a `schedule` failure (left
out), a failure on a branch of no merged PR, an attempt without `startedAt` and an unfinished
one; `feat: b (#4)`'s PR has no first commit, so it has no lead time.

## Gotchas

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
