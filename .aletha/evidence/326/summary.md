## Summary

The ticket asked for the half of keep-current that acts: once you have approved a PR and enabled auto-merge, the orchestrator runs `node tools/ticket.mjs keep-current` and it clicks "Update branch" for you whenever `main` moves, one PR at a time, until each has merged. Before every update it checks again that the PR still has your approval and your armed auto-merge and that `main` did not change lines next to the PR's change; its only write on GitHub is that update. After every update it makes, it checks that GitHub kept your approval and your auto-merge, since that is not yet measured for an update by the App, and stops the whole run if either is gone. `--dry-run` stays as it was.

## Changes

- `node tools/ticket.mjs keep-current [<PR>…]` (without `--dry-run`) works the PRs one at a time, oldest first or in the given order: it reads the PR's selection again, updates it with `update-branch` when it is behind and `main` left its change alone, waits for the new head's required checks and for your auto-merge, and moves on once it merged or was given up.
- PRs it does not update: one that no longer qualifies (reason as in `--dry-run`), one where `main` changed lines next to its change (`its agent re-ships`), one that conflicts, one whose required check failed, one GitHub refused to update with "expected head sha" (someone pushed), and one GitHub does not know. These are skipped and the run goes on.
- The run stops before its next read when GitHub dismissed your approval or cancelled your auto-merge after its own update (the message says which PR to approve or arm again), when a `main-red` issue CI filed appears, when GitHub answers `403` to an update (a missing permission), after 3 h, or on `SIGINT`/`SIGTERM`.
- It waits out what GitHub showed on 2026-11-23: `UNKNOWN` merge state after another merge, cancelled check runs right after an update, and a PR that falls behind again while its checks run (up to 3 updates per PR). A read that fails is repeated after 15 s. Each head gets 25 min for its checks and 15 min from green to merge, and each PR 60 min, before it is listed as still waiting.
- Output is one line per event (`keep-current: PR #<n>: …`) and a closing summary: `keep-current: <a> merged, <b> skipped, <c> still waiting, <d> left alone`, then one line per PR. Exit 0 only when every PR it was given (without a list: every PR that qualified at its first read) merged.
- Your to-do on PRs that need you now ends with: once you have approved and enabled auto-merge, the orchestrator's `node tools/ticket.mjs keep-current` updates this PR for you when main moves.
- `docs/architecture.md` describes it under "Code-owner enforcement" ("Keep-current (#326)": who runs it, what it can and cannot do, what was measured and what was not), and "How the orchestrator picks parallel tickets" says to run it once you have approved and armed waiting PRs.

## After merge

- Decide when the orchestrator may run it for real; until then it only runs `--dry-run`. A first real run on one PR shows whether GitHub keeps your approval after an update by the App. To pick that PR, approve and enable auto-merge on one of your waiting PRs, then have the orchestrator list the candidates; a PR listed as `behind main: would update` is one to name:

      node tools/ticket.mjs keep-current --dry-run

- Then the orchestrator runs `node tools/ticket.mjs keep-current` followed by that PR's number, for example `node tools/ticket.mjs keep-current 350` for PR #350.

## Risks and deviations

- Tightened before start: the ticket now names the limits per PR and per run, the stop on a signal, the summary with its four groups, one PR at a time, the re-read of the selection before every update, the measured behaviour of the prototype logs, and a new module and test file (`tools/ticket/keep-current-run.mjs`, `tools/ticket/keep-current-run.test.mjs`) in its Scope; `main` in `tools/ticket.mjs` now waits for a command that returns a promise of its exit code.
- The trial merge runs on git objects as `--dry-run` does (#325 made the trial merge take any commit), so no temporary worktree of the PR is made, unlike the first ticket text.
- The checks wait is the loop's own poll every 10 s with `checksState` from `tools/ticket/wait.mjs`, not `waitForChecks` of `tools/ticket/checks.mjs`: that one prints `ship:` lines and failed logs and refuses on a cancelled check after 2 min, while keep-current must report one line per event and treat a cancelled run as no failure.
- The check that your approval and auto-merge survived an update runs once the new head's checks are green or red, or before the next update if the PR fell behind first, but no earlier than 2 min after the update, since GitHub moves your approval to the new head on its own time. A PR that ends unmerged (a time limit) is checked before the run moves on, and if that read fails the run stops rather than update another PR unchecked.
- The 3 h run limit stops the run before its next read even when the PR in work may already have merged on GitHub; it is then listed as still waiting.
- Sleeps use `Atomics.waitAsync` with an open message port that keeps Node running, since the repo's lint forbids `setTimeout`; a signal handler wakes the sleep.
- Every test proof runs its own test file by path; no proof runs the test suite.

## Untested until merge

- A real run on this repository: whether GitHub keeps your approval and your auto-merge after an update made by the App (the command stops the run if not), and the timing of a real CI round.
