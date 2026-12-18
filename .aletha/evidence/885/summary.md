## Summary

Track the ratchet baseline’s decline with `aletha metrics summary --days 30 --format csv`. The new last column, `baseline_violations`, counts the violations at the end of each UTC day, so a change in the rolling window cannot look like progress. The daily export includes the same count in CSV, JSON and the job summary.

## Changes

- Sum every file and rule in baseline schema 1 or 2 at the last first-parent commit of the selected ref through each day’s end. Carry the value across quiet days, even outside the window.
- Show zero for empty counts. Leave the cell empty (JSON `null`) and explain why in text if there is no commit or the baseline is absent, invalid or larger than 16 MiB. A removal clears the previous count.
- Write JSON schema 4 by default. Keep schemas 1–3 unchanged for readers that pin a version.
- Pin the daily workflow to schema 4 and check both CSV headers and all 26 keys in each of the 30 JSON rows.

## After merge

none

## Risks and deviations

- Strict JSON readers that need the former 25 columns must use `--format json --schema 3`. CSV readers must accept the extra trailing column.
- Added `packages/core/src/metrics-ci.test.ts`, `packages/core/src/metrics-lead-time.test.ts` and `.agents/skills/verify-aletha/features/metrics-changes.md` to the ticket’s Scope before editing: both tests assert the exact summary CSV suffix, and the map covers both. The `metrics changes` output and the ratchet baseline are unchanged.
- Review exposed two cases where the log hid a baseline change. Added `packages/core/src/metrics.ts` and its test to Scope to keep file type changes separate. Added `packages/cli/src/metrics/baseline.ts`, `packages/cli/src/metrics/hotspots.ts` and the `metrics-hotspots` map to share the bounded reader. A symlink clears the count; when `log.showRoot=false` hides a root diff, the reader checks the root tree.
- The reader skips versions superseded before a requested day ends. It reads at most one changed baseline blob per requested day, not one per merge.

## Untested until merge

- The scheduled GitHub Actions run on `main` and its uploaded artifacts. The workflow’s header and JSON checks ran locally against valid and invalid files.
