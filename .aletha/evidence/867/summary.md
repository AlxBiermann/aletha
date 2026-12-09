## Summary

The ticket asked to move the command guard's `git` rules out of `tools/hooks/command-guard.mjs`, the worst file of the ratchet baseline, into a new module that meets every threshold, and to lower the baseline. The guard decides exactly as before: its test file passes unchanged, and a force-push or a commit with `-n` is still denied with the same message. The guard's baseline drops from 13 counts to 3.

## Changes

- New `tools/hooks/command-guard-git.mjs`: `gitVerdict(args)` returns the `REASONS` key (`force`, `pushNoVerify`, `pushMain`, `commitNoVerify`, `hooksPath`) or null; one classifier per option word (long option, short-option cluster, positional), the refspec check and the global-option scan are functions of their own.
- `command-guard.mjs` wraps `gitVerdict` with `deny` in `checkGit`, so the deny wording stays in one place, and imports `HOOKS_PATH`, `isLongOption` and `gitSubcommandIndex` back.
- `.aletha/baseline.json`: `tools/hooks/command-guard.mjs` goes to `complexity` 1, `max-depth` 1, `max-lines` 1 (measured 13, 4, 436 lines); no entry for the new module.
- `tools/hooks/omp-extension.test.mjs` copies the new module into its temp checkout; `docs/architecture/harness-guard.md` names it.
- `work-ticket/references/refactoring.md` gains the recipe "Classify each argument word instead of nesting `if`s in the scan loop".

## After merge

none

## Risks and deviations

- `gitSubcommandIndex` moved to the new module as well (the ticket did not name it): it reads `GIT_VALUE_GLOBALS`, which the ticket moves; the guard imports it back for its `git credential fill` rules. The global-option scan for `core.hooksPath` now runs as a pass of its own before that index is computed, with the same skipping, so the verdicts are unchanged.

## Untested until merge

none
