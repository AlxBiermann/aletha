## Summary

A repository whose default branch is not `main`, or that has no remote at all, could not use `aletha evidence`, the stop hook or `aletha gate run --changed`: all three measured a branch against the fixed `refs/remotes/origin/main`. They now read the `base` key of `.aletha/policy.json` (added by #921) and fall back to `refs/remotes/origin/main` only when the policy names none. A repository whose policy has no `base`, like this one, behaves exactly as before.

## Changes

- `aletha evidence run`, `rerun` and `check` measure the change key against the merge base with the policy's `base`; under the gate they use the judge's policy, as they already do for the branch prefix.
- When that ref cannot be found, the refusal names it: `git fetch <remote> <branch>` for a ref under `refs/remotes/`, otherwise "create it, or name another ref as base in .aletha/policy.json". Without a `base`, the message is unchanged (`refs/remotes/origin/main`, `git fetch origin main`).
- `aletha gate run --changed` without `--base` uses `base` from the judge's `.aletha/policy.json`. A policy file that exists but cannot be read stops the run before any check runs; a missing file changes nothing.
- The built-in `aletha/map-drift` uses the same default, after the run's `--base` and the row's own `base`.
- `aletha hook stop` without `--base` measures from the policy's `base` too. Its gate run reads that `base` in the work tree, so a map-drift row's own `base` still comes first.
- Docs: `evidence.md`, `gate-runner.md`, `local-mode.md` (including the "Built so far" line), and the feature maps `evidence`, `hook-stop`, `hook-edit` and `gate-run`.

## After merge

none

## Risks and deviations

- `aletha gate run` without `--changed` now also reads the judge's policy when a selected `aletha/map-drift` row has no `base` of its own, because the ticket gives map-drift "the same default". If that policy file exists but is invalid, such a run is refused with the policy's problems. Before this change, the invalid policy was ignored there.
- `aletha receipt check` still measures against `refs/remotes/origin/main`. It is outside this ticket's scope and reads the receipt from that ref.
- `gate run --changed` with a base that does not resolve keeps its existing message (run git fetch, or pass another ref with `--base`) even when the base comes from the policy. The ticket asks for the ref-specific wording only in the evidence refusal.

## Untested until merge

none
