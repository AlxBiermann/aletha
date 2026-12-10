## Summary

The ticket asked `aletha metrics changes` to report the break rate per merged change (#612): how often the ticket's checks went red, read from the rounds files (`rounds.jsonl`) of the passing bundles the change adds or modifies, at the change's commit, as tokens are read from usage files. The CSV gains three columns at its end, `stop_red_rounds`, `test_red_runs` and `handoff`, and the text a per-change `red_rounds=<n> test_red=<n>` and a `rounds:` line. A change whose bundles hold no valid rounds file keeps all three cells empty, never zero, and the text says `not measured: rounds (…)` when no change has one.

## Changes

- New `packages/core/src/metrics-rounds.ts`: `changeRounds(texts)` sums red or hand-over stops, lines of either source whose red checks hold `test`, and hand-over stops over every file; null when no file holds a line, and a file `parseRoundsFile` refuses counts as none (one bad line voids that file).
- `metrics changes --format csv` appends `stop_red_rounds,test_red_runs,handoff` after `cost_usd`; earlier columns are unchanged.
- `metrics changes` text adds `red_rounds=<n> test_red=<n>` to a change line with rounds, and after the tokens line `rounds: <k> of <n> changes, <r> red stop rounds, <t> red test runs, <h> hand-overs` or `not measured: rounds (no change has a valid rounds file in a passing bundle)`.
- The bundle reader in `packages/cli/src/metrics/git.ts` reads the rounds file like the usage file: only for a passing bundle, only up to 16 MiB, with `git cat-file blob`.
- The text output of `metrics changes` moved from `packages/core/src/metrics.ts` (at its 400-line limit) into the new `packages/core/src/metrics-changes-text.ts`, unchanged apart from the rounds line.
- `docs/architecture/metrics.md` defines the columns, their source and that a later commit modifying the same bundle counts its rounds again; `docs/architecture/break-rate.md` links there. The `metrics-changes` feature map and driver cover the new columns with the fixtures `fixtures/metrics/rounds/`.

## After merge

none

## Risks and deviations

- Scope gained, openly on the issue: `packages/core/src/metrics-changes-text.ts` (new, the move above), `packages/core/src/metrics-ci.test.ts` and `packages/core/src/metrics-lead-time.test.ts` (their pinned CSV rows and text gain the new cells and line), and the feature maps `metrics-summary.md`, `metrics-fetch.md` and `metrics-hotspots.md`, which cover `metrics.ts` or `git.ts` and were driven again.
- `.github/workflows/metrics.yml` (protected, added to Scope openly): its "Check the CSV headers" step pins the `metrics changes` header, which gains the three columns; without the change the daily run fails on its first header check. This PR therefore waits for your merge.
- `metrics summary` reads the change table too, so it now reads each passing bundle's rounds file (one more `git cat-file blob` each) without using it yet; its columns come with #868.
- A rounds file holds every round of its ticket so far: a second PR for the same ticket counts the first PR's rounds again, as tokens do. This repo records no rounds before #870, so its own history shows `not measured: rounds` until then.

## Untested until merge

none
