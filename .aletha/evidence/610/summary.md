## Summary

`aletha metrics hotspots` is new. It lists the files the merged changes of a window touched most, next to each file's size and its violations in `.aletha/baseline.json`, as text (the top 20) or as CSV (every file). It reads git only and stays offline, with the same refusals as `metrics changes`. It computes no score and is no gate: it prints counts. On this repo for the 30 days up to 2026-12-03, `docs/architecture.md` still comes first, with 96 of 252 changes, even after #238 split it.

## Changes

- `aletha metrics hotspots [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--format text|csv]`, with the defaults `main`, today in UTC, 30 days and `text`. The window is the one `metrics summary` uses: both border days count, and `--until` and `--window` are checked with its messages before git is read.
- One row per file a change of the window added or modified that is still a regular file at `--ref`. Evidence bundles are left out, because every PR adds one. The text counts changed paths that are gone from the tree.
- Columns: `changes`, `bytes` (the size at `--ref`) and `violations` (the sum of the file's baseline counts at `--ref`). `violations` is `-` in text and empty in the CSV, with a `not measured:` line in the text, when the tree has no baseline or it does not parse.
- Pure core in `packages/core/src/metrics-hotspots.ts`, git reads in `packages/cli/src/metrics/hotspots.ts`. `addDays` in `metrics-summary.ts` is now exported so both windows share the day arithmetic.
- New driver and feature map `metrics-hotspots`, and a section `docs/architecture/metrics-hotspots.md` with one index line. The sibling maps `metrics-changes`, `metrics-summary` and `metrics-fetch` name the new subcommand and were driven green again.

## After merge

none

## Risks and deviations

- **`1 day` for a one-day window.** The ticket writes the first line as `(<window> days)`. For `--window 1` the text says `(1 day)`, as `metrics summary` does. Every other window reads exactly as the ticket says.
- **The driver reads no fixture.** It builds its history in an empty temp repo with fixed dates, as the ticket's P1 asks, so it exports `fixtures = []`. A schema-2 baseline needs measured values for every count, so the driver and the tests write schema 1.
- **The vendored bundle does not have the command yet.** `tools/vendor/aletha.mjs` gets `metrics hotspots` with the next promote. Until then it runs as `node packages/cli/src/bin.ts metrics hotspots`.

## Untested until merge

none
