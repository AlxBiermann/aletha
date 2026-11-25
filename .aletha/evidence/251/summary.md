## Summary

The ticket asked for the daily K-2 numbers: one row per day with the revert rate and the evidence share over a rolling window, as text, CSV and JSON. `trellis metrics summary` now builds those rows from the per-change table of `trellis metrics changes`, offline from git. On this repo's history up to `788349d`, the 30 days ending 2026-11-22 show 71 changes, none reverted, and 70 of 71 with evidence (0.9859). The future `trellis level` command will read the same rows through one exported function, so both commands always show the same numbers.

## Changes

- New command `trellis metrics summary [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--days <n>] [--min-sample <n>] [--format text|csv|json]` (defaults: `main`, today in UTC, 30 days, 1 row, minimum sample 1, text).
- Each row covers the UTC days from `until − window + 1` to `until`, both whole days. Every day in the range gets a row, also a day without merges.
- A revert counts from the day it merged. A revert of a revert (a re-land) undoes it only from the re-land's day on, so old rows do not change when history grows.
- Rates have four decimals, rounded half up. A rate is empty, never 0, when the window has fewer changes than `--min-sample` (with the default of 1, that means no changes at all).
- The CSV header is a documented contract (`docs/architecture.md`, "Metrics", "Daily summary"). Columns are only ever appended. The CI, lead-time and token columns stay empty until the GitHub snapshot tickets fill them, and the text output says why each group is missing.
- Invalid options exit 1 and name the option: an impossible `--until`, a `--window` or `--days` outside 1–3660, a `--min-sample` below 1, an unknown `--format`. The existing refusals still apply: unknown ref, shallow or partial clone, outside a repository.

## After merge

none

## Risks and deviations

- Before starting I tightened the ticket. I added `--min-sample` with its proofs (P11, P12), a rule that every day gets a row, upper limits of 3660 for `--window` and `--days`, `--until` from 1970-01-01 on, `min_sample` in the JSON, and a unit test that compares the three formats.
- The `metrics changes` feature map now covers only that command's own files, so a change to the summary does not force a re-drive of `changes`. Both maps cover the shared `index.ts` and `git.ts`.
- `reverted` in the summary can differ from `reverted_by` in `metrics changes`. The change table shows the final state of the whole history, while the summary judges each day by the history up to that day.

## Untested until merge

none
