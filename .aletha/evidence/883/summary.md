## Summary

You asked (#650) that a strict reader of `aletha metrics summary --format json`, such as Delos,
can tell which row shape it got and ask for the one it knows. The JSON now says its schema: 1 for
the 19 columns before #645, 2 for all 21 (the default). `--schema <n>` pins the shape, and a test
blocks the next appended column until it gets a new schema number. The daily metrics workflow now
pins `--schema 2`, so it does not break when a column is appended later. That workflow is a
protected file, so this PR ends `awaiting human merge`.

## Changes

- `aletha metrics summary --format json` writes `"schema": 2` by default (it said `1` before, even
  after #645 added two columns). Rows have all 21 columns, as before.
- `--format json --schema 1` writes `"schema": 1`, and each row has only `date` through
  `tokens_per_change`, with the same values as schema 2. `--schema 2` gives the default output.
- An unsupported schema or one that is not a whole number exits 1 before git is read, with
  `metrics summary: --schema 3: supported 1, 2; omit --schema for the latest (2)`. `--schema` with
  `--format text` or `--format csv` exits 1 with `--schema applies to --format json only`.
- `SUMMARY_SCHEMAS` in `packages/core/src/metrics-summary.ts` lists each schema with its column
  count. A test in `metrics-summary.test.ts` fails, naming `SUMMARY_SCHEMAS`, when
  `SUMMARY_COLUMNS` has more columns than the latest schema. The CSV output does not change.
- `.github/workflows/metrics.yml` (the daily metrics run) now asks for `--schema 2`. It fails the
  run unless `summary.json` says schema 2 and every row has exactly the first 21 summary columns.
  Before, it required `schema === 1`, which the new default would have broken. Its test
  `tools/ci/metrics-workflow.test.mjs` covers the pinned command and the wrong-schema cases.
- Docs: `docs/architecture/metrics.md`, "Daily summary", lists the columns of each schema, the
  rule that each appended column gets a new schema number, and `--schema`. The feature maps
  `metrics-summary`, `metrics-changes`, `metrics-fetch`, `metrics-hotspots` and `level` are
  updated and driven again.

## After merge

- Delos (AlxBiermann/delos#171, #173): call
  `aletha metrics summary --format json --schema 2` (or `--schema 1` for the old shape), and accept
  only that `schema` value. An Aletha checkout from before this merge refuses `--schema` as an
  unknown option (exit 1, `error: unknown option '--schema'`): on that error, call it again
  without `--schema` and accept `"schema": 1`.

## Risks and deviations

- Added to the ticket's Scope during the work: `.github/workflows/metrics.yml` and
  `tools/ci/metrics-workflow.test.mjs` (the daily run checked `schema === 1`, so the new default
  would have turned it red), and the feature maps `metrics-changes.md`, `metrics-fetch.md`,
  `metrics-hotspots.md` (they cover `packages/cli/src/metrics/index.ts`, where `--schema` is
  registered) and `level.md` (it covers `packages/cli/src/metrics/summary.ts`). Removed from
  Scope: `packages/core/src/metrics-lead-time.test.ts`, which did not need a change.
- A reader that checked `schema === 1` without pinning sees `2` after merge. Pinning
  `--schema 1` gives it the same columns it read before #645. The values can differ in one
  column: before #645 `tokens_per_change` was always `null`, and now it is filled when the
  window's changes have usage files.

## Untested until merge

- The daily metrics run on `main`. Its check script runs in `tools/ci/metrics-workflow.test.mjs`
  against good and bad files, and zizmor 1.32.0 (`--offline --no-config .github`) reports no
  findings. The first real run happens after merge.
