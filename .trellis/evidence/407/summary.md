## Summary

#380 let four timer polls in two test files into the ratchet baseline instead of fixing them. The tests of `trellis correct propose` and `trellis gate run` that kill a check no longer sleep and look again until a process is gone or a PID file is written: they wait for the event itself. The baseline drops both files' `trellis/no-imperative-timers` counts, so the ratchet now refuses any new timer there.

## Changes

- `packages/cli/src/gate/run.test.ts` and `packages/cli/src/correct/propose.test.ts`: a check that starts a process a test must see end first opens the write end of a FIFO (`exec 3>x.fifo`); the process inherits it and the test's read of the FIFO ends exactly when the process exits, killed or not.
- Where a SIGTERM is raised inside `spawn` itself, before the shell runs a line, the test's patched `spawn` hands the FIFO to the shell as fd 3 at spawn, so there is no window in which the process could end unseen.
- A PID the test must have before it sends SIGTERM (the check's `sleep`, the check's shell) comes through a FIFO too: the read returns once the check has written it. A PID file a finished check wrote is read once, and a missing or empty one kills nothing.
- After each test, a FIFO reader still waiting for a writer (a test that failed before its check ran) is released, so it does not hold a thread of the test worker for the rest of the file.
- `.trellis/baseline.json`: the two files' `trellis/no-imperative-timers` entries are gone (lowered with `node tools/gate/checks/ratchet.mjs update`).
- The feature maps `correct-propose`, `correct` and `gate-run` say how these tests wait; the three features were driven again.

## After merge

none

## Risks and deviations

- Scope grew by the three feature maps whose `covers` match the changed test files (`gate:map-drift` requires them); `gate-run.md` is also in #390's Scope.
- Started with `--allow-overlap` on `.trellis/baseline.json` against #192 at the orchestrator's word: the two tickets remove different keys.
- The fifth admitted timer, the `setImmediate` in `tools/identity/token-file.test.mjs`, stays: it is under protected `tools/` and outside this ticket.
- Two existing waits in `run.test.ts` that are not timers stay as they are: the shell loop `while [ ! -e holds.go ]; do sleep 0.01; done` inside one check, and the `Atomics.wait` loop that deliberately holds the event loop until the check's shell is a zombie.

## Untested until merge

- The FIFO waits on Linux (`gate-exec`): mkfifo and blocking FIFO opens behave the same there, but only the Linux runner shows it; here they ran on macOS.
