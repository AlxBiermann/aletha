## Summary

The ticket asked `aletha metrics summary` to report the break rate of each day's window (#612), next to the flake rate it must be read with. The summary now appends four columns, `rounds_changes`, `break_changes`, `break_rate` and `red_rounds_per_change`, computed from the per-change rounds that `metrics changes` already reads (#864), without reading the rounds files a second time. A window where no change has rounds data leaves all four empty, never zero, and both rates stay empty below `--min-sample` changes with rounds data. The JSON output gets schema 3, and the daily metrics run pins it.

## Changes

- `metrics summary --format csv` appends `rounds_changes,break_changes,break_rate,red_rounds_per_change` after `cost_per_change_usd`. `rounds_changes` counts the window's changes with rounds data and `break_changes` those of them with at least one red test run. `break_rate` is `break_changes` over `rounds_changes` (4 decimals). `red_rounds_per_change` is their red stop rounds per change (2 decimals). Both are rounded half up from the exact fraction.
- The text prints, right after the flake-rate line, `break rate <r> (<k> of <n> changes with a red test run), red stop rounds per change <x>`, or `-` with the reason (`<n> of <changes> changes with rounds data: below the minimum sample of <m> changes`), or `not measured: break rate (no change in the window has a valid rounds file in a passing bundle)`.
- `--format json` defaults to the new schema 3 with all 25 columns; `--schema 1` and `--schema 2` still write the old row shapes; `--schema 4` is refused naming `1, 2, 3`.
- `.github/workflows/metrics.yml` pins `--schema 3` and checks the new summary header and that `summary.json` holds schema 3 with 25 columns; `tools/ci/metrics-workflow.test.mjs` follows.
- `packages/core/src/metrics-summary.ts` was at its 400-line limit. The window's break-rate columns and their text line now live in `metrics-rounds.ts`, and the summary's tokens line moved, unchanged, next to `windowTokens` in `metrics-tokens.ts`. The half-up rounding these modules and `summaryRate` each had is now one function in the new `packages/core/src/half-up.ts`.
- `docs/architecture/metrics.md` defines the columns and says that `break_rate` is read next to `flake_rate`; `docs/architecture/break-rate.md` gets a paragraph that links there. The `metrics-summary` feature map and its driver cover a day with a break rate.
- The CLI tests share their JSON checks and GitHub snapshot runs to stay within the new 600-line test limit. The break-rate proof still runs both the core and CLI cases, and the CLI now checks that schema 2 omits all four new columns.

## After merge

none

## Risks and deviations

- Scope gained, openly on the issue: `packages/core/src/metrics-rounds.ts` and `packages/core/src/metrics-tokens.ts` (the line-limit move above), `packages/core/src/half-up.ts` (the shared rounding), `packages/core/src/level.test.ts` (its `SummaryRow` fixture needs the four new keys to type-check), `packages/core/src/metrics-ci.test.ts` and `packages/core/src/metrics-lead-time.test.ts` (their pinned summary rows gain the empty cells), and the feature maps `level.md` and `metrics-changes.md`, which cover those files and were driven again. `packages/cli/src/metrics/summary.ts` left Scope: it needed no change.
- `.github/workflows/metrics.yml` and `tools/ci/metrics-workflow.test.mjs` are protected paths, so this PR waits for your merge.
- Proof criteria changed openly: the review asked for `break_changes`, the numerator of `break_rate`, as its own column (as `reverted` and `ci_flaky_runs` are for their rates), so the text prints its count from data. P1's claim now says the four columns, not three, stay empty; its command is unchanged.
- `aletha level` reads the same rows. No level criterion reads the new columns, so its output does not change.
- This repo records no rounds before #870, so its own daily summary shows `not measured: break rate` until rounds files reach merged bundles.

## Untested until merge

- The daily run of `.github/workflows/metrics.yml` against `main`. Its header check is tested by `tools/ci/metrics-workflow.test.mjs` (P3), but the scheduled run itself happens only after the merge.
