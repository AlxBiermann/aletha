## Summary

The ticket asked for the flake rate of K-2: how often a CI run fails and then passes when re-run on the same commit. `trellis metrics summary` and `trellis metrics changes` now take `--github <file>`, the snapshot that `trellis metrics fetch` writes, and fill their CI columns from it, offline. Without `--github` both commands print exactly what they printed before. The proofs use a fixture snapshot; this repository's own flake rate needs a snapshot fetched with a token first, and a window that starts on or after its first day: `metrics fetch --since 2026-11-17`, then `metrics summary --github .trellis/.cache/metrics/github.json --window 7` (the default 30-day window would start before the snapshot and stay empty).

## Changes

- `metrics summary --github <file>` fills `ci_runs`, `ci_flaky_runs` and `flake_rate` for each day's window; text prints for example `flake rate 0.2857 (2 of 7 CI attempts)`.
- `metrics changes --github <file>` fills `ci_runs` and `ci_flaky_runs` per merged change, found through the change's pull request: the runs on its branch while it was open.
- Counted are finished attempts (success or failure) of `push`, `pull_request` and `merge_group` runs; `pull_request_target` runs (`protected-paths`, red by design) and cancelled, skipped or unfinished attempts are left out. A flaky attempt is a success right after a failure of the same workflow and event on the same commit.
- A day the snapshot does not cover (before its `since`, after the day it was fetched) stays empty instead of showing 0, and the text says why.
- The snapshot is checked before git is read: a missing file, broken JSON, a schema problem (one line per problem, key path first) or a snapshot of another repository than `origin` stops the command with nothing computed.
- `docs/architecture.md` (Metrics, "Flake rate") holds the definitions and the known limits.

## After merge

none

## Risks and deviations

- Before starting I tightened the ticket: one ordering rule for "flaky" (a success right after a failure among the counted attempts of the same workflow, event and commit) replaces the two separate cases, so failure, cancelled, success counts once and failure, success, success counts once, not twice.
- Also tightened: a change's runs are those created from the PR's opening to its merge (not every run before the merge), so runs of an earlier PR from a reused branch do not count; a PR opened before the snapshot's `since` stays empty because its first runs are missing; days after the snapshot's fetch day stay empty.
- Left out by event (`pull_request_target`), not by workflow name, so nothing names this repository's workflows.
- `timed_out` attempts are not counted, as the ticket lists only success and failure.
- Known limits: a red run fixed by a new commit, a flaky test that passed the first time and local gate runs are invisible to this rate; a flake whose failed attempt lies before the snapshot's `since` is missed.
- The `summary` subcommand definition moved into its own function in `packages/cli/src/metrics/index.ts` to stay within the 60-line limit per function.
- A change is matched to its PR by merge commit, else by the `(#n)` in its subject, as the ticket says. A cherry-pick of a PR's commit onto `main` with the same `(#n)` would therefore be given that PR's runs as well; this repository squash-merges, so it does not happen here.
- The ticket's Scope line for `packages/core/src/index.ts` names `SnapshotAttempt` for re-export; it is not exported, because nothing imports it yet (`SnapshotRun` is).

## Untested until merge

- The flake rate of this repository's own runs: the proofs use `fixtures/metrics/github/snapshot.json`, because a real snapshot needs a token and is not in git.
