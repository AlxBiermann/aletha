## Summary

The ticket asked for the automatic renewal test to stop waiting one turn of the event loop. The test now waits, for at most one second, until `token.json` holds the renewed expiry. Nothing changes for a user of the repo: the launcher's code and the test's name, inputs and assertions are the same. The last `aletha/no-imperative-timers` count leaves the baseline.

## Changes

- Replace the `setImmediate` wait in "renews by itself when the token reaches the 30-minute margin" with `expect.poll` on the expiry in `token.json`. It reads every 50 ms and fails after 1 second, Vitest's defaults. The imports, the assertion after it, the call count and the cleanup are unchanged.
- Remove the count for `tools/identity/token-file.test.mjs` from `.aletha/baseline.json` with `node tools/gate/checks/ratchet.mjs update`.
- Add the recipe "Wait for the state a test asserts, not for a turn of the event loop" to the refactoring playbook.

## After merge

none

## Risks and deviations

No baseline drift. The target's one count went from 1 to 0; it had no measured value and no other entry changed. Because this was the rule's last count, `ratchet update` also listed `aletha/no-imperative-timers` under `cleared`: the ratchet still knows the rule with no count left, so it cannot be admitted again as a new rule. Checked once in a scratch copy, not kept as a proof: without the new wait the existing assertion reads the old 30-minute expiry and fails, so the wait observes the replaced file and not only the second mint.

## Untested until merge

none
