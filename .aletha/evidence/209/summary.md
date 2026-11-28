## Summary

Under load the stop hook's gate ran out of its 150 s budget inside the `test` check, blocked the stop like a red verdict on the change and used one of the three loop-guard rounds. This PR changes the product (`aletha hook stop` and the gate config): a run the budget cut off before any check that finished was red now lets the stop through with a stderr line naming the unfinished checks and counts no round, and a new `stop.skip` list in the gate config names checks the stop gate leaves out. This repo's own stop hook changes only after the vendored bundle is promoted; leaving `test` out of it is the follow-up #561 (protected files).

## Changes

- `aletha hook stop`: when every red check was killed by the budget or not run, the stop is allowed, stderr says which checks did not finish, and the loop guard's state is left as it was.
- `aletha hook stop`: runs every check except those in the gate config's `stop.skip`.
- Gate config schema: `stop.skip` is a non-empty list of check ids; an unknown id, a repeated id or a list naming every check is refused with its key path.
- `runGate` reports `outOfBudget`, the checks the budget cut off, when they are the run's only red checks.
- New fixtures and driver steps for the skip and the cut-off cases; feature maps `hook-stop` and `gate-run` and the architecture sections on self-hosting, one command and parallel work describe the new behaviour and this repo's state.

## After merge

- Promote the CLI bundle so this repo's stop hook gets the change (due anyway for #296): `pnpm promote`, then commit `tools/vendor/aletha.mjs` in a promote PR.
- After that promote, let an agent work #561, which sets `"skip": ["test"]` in `.aletha/gate.json`; it waits for your merge.

## Risks and deviations

- A check that hangs because of the change, not because of load, now lets the stop through too, without a verdict; the pre-push gate (every check, 1200 s budget) and the required checks `gate` and `gate-exec` still judge it before any merge.
- The stderr line of a cut-off is not shown to the agent: an allowing verdict carries no reason in any harness format, and this repo's omp extension reads only the verdict.
- The ticket's original criterion (three gates at once, then the stop hook prints no block) is not proven here: it needs #561, and a proof may not run the test suite. Criteria were rewritten before `start`.
- `runGate`'s budget deadline still reads the real clock; the hook's tests replace the whole gate run instead, and the runner's timeout tests keep their existing short real budgets.
- The ticket's Decision calls the runner's new field `unfinished` and has it list every check that did not finish; the code names it `outOfBudget` and sets it only when those checks are the run's only red ones. A check that exits by itself just as the budget runs out now counts as finished and is judged by its exit code (before, it was red as timed out).

## Untested until merge

- The driver and the tests ran on macOS only; the cut-off fixtures wait on a file with `sleep 0.1` in `/bin/sh`, which plain Ubuntu has too, but no Linux runner has run them.
