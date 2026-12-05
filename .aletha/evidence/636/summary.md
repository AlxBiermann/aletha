## Summary

`aletha metrics changes` and `aletha metrics summary` now measure the token part of the cost per merged change. They read it from the usage files (`usage.jsonl`, #635) in the passing evidence bundles of each change, read at the commit that merged it. Until now, `tokens` and `tokens_per_change` were always empty, with "no data source".

## Changes

- `metrics changes` fills `tokens` with input, output, cache-read and cache-write tokens over every session of every usage file in a change's passing bundles. Per session, the file's last line counts, because the file is only ever appended to. Two new columns are appended: `tokens_by_model` (`model=tokens;…`) and `cost_usd` (four decimals; empty when one session reported no cost).
- Text output: a change line gets `tokens=<n>`, and after the totals comes `tokens: <k> of <n> changes, <sum> tokens, <cost> USD`. The `not measured:` line no longer names tokens, and `--github` no longer ends with one.
- `metrics summary` fills `tokens_per_change` (rounded to a whole number) and appends `token_changes` and `cost_per_change_usd`. Both per-change values are empty below `--min-sample` changes with tokens. The text prints a tokens line, or `not measured: tokens (no change in the window has a usage file)`.
- A bundle that fails, or a usage file that is invalid, contributes nothing. A change without tokens leaves all three cells empty, never zero.
- The level table refuses the two new columns, like `tokens_per_change`: no level judges cost.
- New pure module `packages/core/src/metrics-tokens.ts`; `readBundleAt` also reads `usage.jsonl` (`git cat-file blob`). `.github/workflows/metrics.yml` checks the two extended CSV headers (its test compares them with `docs/architecture/metrics.md`).
- Docs (`metrics.md`, `metrics-ci-minutes.md`, `maturity-levels.md`) and the feature maps `metrics-changes`, `metrics-summary` and `level` are updated. The `metrics-changes` driver now drives a bundle with a usage file.

## After merge

- Nothing to do: the numbers grow as tickets merge with a `usage.jsonl` in their bundle; this repo writes them only after #637.

## Risks and deviations

- Outside Scope:
  - tests whose pinned output gained the new columns or the tokens line: `metrics.test.ts`, `metrics-ci.test.ts`, `metrics-lead-time.test.ts`, `metrics-summary.test.ts`, `level.test.ts`, `level-table.test.ts`;
  - `level-table.ts`: it refuses the new token columns;
  - the `metrics-summary` driver, the `level` feature map, `metrics-ci-minutes.md` and `maturity-levels.md`;
  - `.github/workflows/metrics.yml` (protected: this PR waits for the owner), whose header check would otherwise fail on the appended columns.
- `token_changes` is a column beyond the ticket. It gives the text its "k of n changes" and makes `--min-sample` visible.
- Text output of `metrics changes` changes for every repo: a new `tokens:` line after the totals. CSV and JSON only gain appended columns.
- Only usage written before a ticket's last commit reaches its merged bundle, so tokens undercount until #640.
- `cost_usd` is what the harness reports. Claude Code usually reports none, so a change with a Claude session mostly has no cost.

## Untested until merge

How the numbers look on this repo's real history. No merged bundle here holds a `usage.jsonl` yet.
