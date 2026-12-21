## Summary

Merge this PR yourself: it changes files under the protected `tools/`. The ticket asked to remove
the five `aletha/no-swallowed-catch` counts in `ship`, its check watch and `keep-current` without
changing what they do. Each `catch` now handles only the failure it expects: malformed JSON, a
file the filesystem refuses to probe, or a failed git call in the trial merge. An unexpected
error, such as a bug in the code, now stops the command instead of being reported as malformed
output, a missing hook or an unkept change key. Messages, exits and the existing tests are
unchanged.

## Changes

- The three JSON reads go through `parseJsonOrUndefined` of `tools/ticket/github.mjs`, the shared
  parser #1033 added, which catches only a `SyntaxError`.
- `tools/ticket/checks.mjs`: only a `SyntaxError`, JSON that is not a list, or a list holding
  `null` gives the same `output that is not JSON: …` error as before.
- `tools/ticket/commands/ship-merge.mjs`: only a `SyntaxError` makes the PR's review decision
  unknown (`null`); JSON `null` still reads as unknown.
- `tools/ticket/commands/ship.mjs`: the pre-push hook is probed through the existing
  `probePath` of `tools/identity/session-check.mjs`. A path the filesystem cannot access still
  counts as not executable; any other failure propagates.
- `tools/ticket/keep-current.mjs`: a record missing at the PR head is a distinct value (a
  `Symbol`), so `undefined` means no JSON. A bundle that is not JSON or has no `runs` list still
  means the key is not kept, without a trial merge. Only the plain `Error` that the trial merge's
  git helpers (`tools/lib/change-key.mjs`, `source-hash.mjs`) throw still counts as not kept. A
  `TypeError` or any other subclass propagates.
- `.aletha/baseline.json`: `node tools/gate/checks/ratchet.mjs update` removed only the five
  counts for these four files. They were the last ones of `aletha/no-swallowed-catch`, so the tool
  also lists the rule under `cleared`: it stays enforced, and no file may break it.
- `.agents/skills/work-ticket/references/refactoring.md` gets one recipe citing #1034.

## After merge

none

## Risks and deviations

- Baseline drift: none beyond the five listed counts. The ratchet update lowered exactly
  `tools/ticket/checks.mjs`, `tools/ticket/commands/ship-merge.mjs` and
  `tools/ticket/commands/ship.mjs` from 1 to 0 and `tools/ticket/keep-current.mjs` from 2 to 0.
  It kept every other entry from `origin/main`. After #1184 removed the last other count of the rule on
  `main`, a plain merge dropped the rule's name and `ratchet` went red; the update was run again on
  the baseline of `origin/main`, which added the rule to `cleared`.
- The trial-merge failure is identified by the exact class `Error`, because `change-key.mjs`
  throws no named error type, and that file is outside this ticket's Scope. A future change that
  throws a subclass there would propagate instead of counting as not kept. That fails closed,
  because `keep-current` would update nothing.
- A throwaway probe, deleted before commit, drove `catchUpOf` with a mocked `mergeKeepsKey`. It
  showed the same verdict as `origin/main` for a bundle that is not JSON, JSON `null`, a non-list
  `runs` and a git failure in the trial merge (`merge-here`, so no update). The one difference is
  that a `TypeError` now propagates where `origin/main` returned "not kept".
- The scratch Git helper from #1005 was not needed: no test file changed.

## Untested until merge

none
