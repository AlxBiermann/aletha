## Summary

`aletha metrics hotspots` gets a last column, `findings`: per file, the blocker and major findings of the review records merged in the window. This puts the review defects next to the change count, the size and the baseline violations from #610, so a file that draws corrections stands out. On this repo over its whole history, `tools/hooks/command-guard.mjs` has 25 such findings and `tools/gate/checks/actions-pinned.mjs` 8, the counts the ticket found by hand. Nothing else about the command changes; the order of the rows stays as it was.

## Changes

- New column `findings`, last in the CSV and ` findings=<n>` at the end of each text line: the `MUST_RESOLVE` findings (blocker, major) whose `file` is the row's path, from the review records the changes of the window merged, one per issue. Once at least one record was read, a row without a finding shows `0`.
- A record that a change only moved from one evidence root to another does not count as merged. Git reports such a move as an addition, and without this rule the rename of the evidence root (#471) would pull every older review into the window. A record merged in the window and moved later counts once, under its new path.
- When the window merged no review record, `findings` is `-` (text) or empty (CSV) on every row, and the text ends with `not measured: findings (no review record merged in the window)`. When records were merged but none could be read, the cells stay empty as well, with `not measured: findings (no review record of the window could be read)`.
- A record the tree no longer has, one over the read bounds and one that does not parse are skipped, and the text says `review records: <m> of <n> read`. The line is left out when every record was read.
- The records are read from the tree of `--ref`, once, and only those of the window. The read bounds are the ones `aletha level` uses: the constant moves from `level.ts` to `packages/cli/src/metrics/git.ts` as `TREE_TEXT_BOUNDS`, because importing it from `level` would close an import cycle.
- Driver, feature map and `docs/architecture/metrics-hotspots.md` cover the column. The maps `level`, `metrics-changes`, `metrics-summary` and `metrics-fetch`, which cover the moved constant, name it and were driven green.
- `.aletha/corrections.jsonl` gets two lines of the class `tree-scan-test-missed-before-ship`. In #404 and #610 a test that scans the whole tree failed only in ship's pre-push suite. `gate:test` already stops such a change before `main`, so the lines name it as the rule.

## After merge

none

## Risks and deviations

- **The scope grew by the moved constant.** The ticket asks for "the bounds `aletha level` uses". Importing them from `level.ts` would close a cycle (`level` imports `metrics`), which `gate:boundaries` refuses. So they moved to `git.ts`, which `level` already reads, and four more maps had to say so. The issue's Scope lists these files.
- **Empty cells when no record could be read.** The ticket asks for empty cells only when the window merged no review record. With records merged but none readable, a `0` would claim a measurement that did not happen, against the CSV rule that an empty cell means "not measured" and never zero. So the cells stay empty and a second `not measured: findings` line says why.

## Untested until merge

none
