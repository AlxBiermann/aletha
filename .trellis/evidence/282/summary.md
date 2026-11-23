## Summary

The ticket asked to remove the two `setTimeout` calls that the new lint rule `trellis/no-imperative-timers` reports in the runner of `trellis gate run`, without losing what earlier fixes proved: a check still running when the time budget ends is killed with everything it started, a process that detaches itself does not keep the gate waiting, and a terminate signal stops the running check first. Both timers are gone and every one of those tests still passes, also under heavy load. For someone running the gate nothing changes, except that a finished check's result now arrives at once instead of up to half a second later when a detached process still holds its output. This clears the way for #171, which turns the rule on for this repo.

## Changes

- The budget deadline is now an `AbortSignal.timeout` instead of a `setTimeout`; when it fires, the check's whole process group is killed as before and the check is red with the same "timed out" line and the output it printed so far.
- The half-second wait after a check's shell exits is gone: the result is taken the moment the shell exits, from everything read by then. Node's event loop reads what is already in the output pipes before it reports the exit, so nothing the check printed is lost.
- A new test holds the gate's event loop until a red check's shell has exited, so its 2,000 lines of output are still unread in the pipe at the exit, while a detached process keeps the pipes open: the report counts every line and comes well before the detached process ends.
- The `gate-run` feature map describes the deadline and the end of a check in these terms.

## After merge

none

## Risks and deviations

- The ticket suggested bounding the wait for the output pipes to close by the deadline or by the check's exit. Bounding it by the deadline would let a detached process hold the gate until the budget runs out, so the result is now taken at the exit and the pipes are closed, with no wait at all. That rests on how Node's event loop (libuv 1.51) orders events: on Linux it handles a child's exit after every other ready event of the same poll, on macOS it collects exited children after them too. Measured on this Mac with the loop held until the shell had exited (its output, 9 KB and 48 KB, still unread in the pipe): in 600 runs the output at the exit was never shorter than at the close. Known limit: on Linux, if the gate ran a second child process at the same time, that child's exit could make libuv report the check's exit before its last output is read; the gate runs no such second process today (its git calls finish before a check starts), and a cut output could only shorten a red check's report or turn a built-in check red for a missing result line, never turn a check green.
- The deadline is not passed to Node's `spawn` as its `signal` option: that kills only the check's shell, not its process group (checked: a background `sleep` survived), and reports the abort as a start error.
- Output a check's leftover background processes print after its shell has exited is no longer collected; those processes were already killed at that moment and never counted toward the result.
- Untouched on purpose: the known gap of #217 (a signal arriving just as a check ends can be dropped). The signal handlers are now removed at the shell's exit rather than up to half a second later; the gap itself is the same.

## Untested until merge

none
