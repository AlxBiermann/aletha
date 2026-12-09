## Summary

The ticket asked to move the command guard's request rules (`gh`, `curl`, `wget`) out of `tools/hooks/command-guard.mjs` into a new module that meets every threshold, so the guard leaves the ratchet baseline. The guard decides exactly as before: its test file passes unchanged, and `gh auth status --show-token` and an API merge through `curl` are still denied with the same message. `tools/hooks/command-guard.mjs` has no baseline entry left, and the new module has none either.

## Changes

- New `tools/hooks/command-guard-gh.mjs`: `ghVerdict`, `curlVerdict` and `wgetVerdict` return the `REASONS` key or null, with their tables, the `gh auth` and cobra readings, and `scanArgs`, now one reader per kind of word (`--`, long option, short-option cluster, positional) returning the words it adds and how many following words it took.
- `command-guard.mjs` looks the program up in a `Map` of verdict functions (`gh`, `git`, `curl`, `wget`) and wraps the key with `deny` in `checkArgv`, so the deny wording stays in one place; `execGhAllowed` imports `scanArgs` and `GH_VALUE_FLAGS` back.
- `.aletha/baseline.json`: the guard's entry goes from `counts` and `values` (`complexity` 13, `max-depth` 4, `max-lines` 436 lines before); `ratchet update` also lists `max-lines` under `cleared`, as no file in the repo exceeds it any more.
- `tools/hooks/omp-extension.test.mjs` copies the new module into its temp checkout; `docs/architecture/harness-guard.md` names it.
- `work-ticket/references/refactoring.md` gains the recipe "Give each kind of argument word its own reader that returns what it adds".

## After merge

none

## Risks and deviations

- `REAL_BRACE` moved to the new module as well (the ticket did not name it): `isExpanded` reads it; the guard imports it back for its App token rules, so the pattern stays defined once. `DYNAMIC_WORD`, used only by the moved functions, moved with them.
- `checkGit` is gone: the `git` verdict goes through the same `Map` and `deny` wrapper as the other three programs.
- `main` had not changed the guard since #867 merged; nothing differed from the ticket's plan.

## Untested until merge

none
