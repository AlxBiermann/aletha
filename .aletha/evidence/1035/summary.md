## Summary

The ticket asked to remove two ratchet baseline counts in the subprocess runner and the promote
tool without changing their behaviour. `run` in `tools/lib/sh.mjs` now decides how a child ended
apart from building its result, and `promote` keeps a source path unresolved only when the
filesystem cannot resolve it, instead of hiding every failure. Exit codes, stream contents,
timeout and signal notes, promote refusals and the bundles stay as they were.

## Changes

- `tools/lib/sh.mjs`: `syncEnding` maps a `spawnSync` result to its exit code and note (124 on
  timeout, 1 on a spawn error or signal, else the child's status); `result` builds
  `{ code, stdout, stderr, out }`; `afterOutput` puts a note on its own line only after printed
  output, while the timeout note always starts a new line. `run` drops from complexity 11 to 5.
- `settle` (used by `runForwarding`) uses the same `result`, `afterOutput` and `timeoutNote`, so
  both runners keep identical texts.
- `tools/promote.mjs`: `real()` falls back to the unresolved path only for `ENOENT`, `ENOTDIR`,
  `ELOOP`, `EACCES`, `ENAMETOOLONG` and `ERR_INVALID_ARG_VALUE` (a NUL byte); any other error
  propagates.
- `.aletha/baseline.json`: `node tools/gate/checks/ratchet.mjs update` removed only
  `tools/lib/sh.mjs` (`complexity` 1, values `[11]`) and `tools/promote.mjs`
  (`aletha/no-swallowed-catch` 1). Since main's earlier G-3 tickets, `tools/lib/sh.mjs` held the
  last `complexity` count, so `complexity` moves to `cleared` and stays known; no other count,
  value or cleared rule changed.
- `.agents/skills/work-ticket/references/refactoring.md`: the new recipe "Classify how a child
  ended apart from what it printed" follows "Resolve only the links that matter to the caller".

## After merge

none

## Risks and deviations

- A `realpathSync` failure with another code (for example `EIO`) now ends `promote` with that
  error before any bundle is written, where before it kept the path and could only change whether
  an admitted line counted as admitted. All 306 source-map entries of today's two bundles resolve,
  and `promote --check` reports the same fresh sizes and hashes as with `main`'s `promote.mjs`.
- `settle` was changed with `run` so the two runners share one assembler; its results are
  unchanged.
- Baseline drift: none beyond the two removed entries and `complexity` joining `cleared`. CI's
  `ratchet` refused the merged PR head because a plain merge had dropped `complexity`; the repair
  restored `main`'s baseline and ran `node tools/gate/checks/ratchet.mjs update` on it.

## Untested until merge

none
