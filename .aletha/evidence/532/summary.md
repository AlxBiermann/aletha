## Summary

The ticket asked that `pnpm gate` (`tools/gate/launch.mjs`, also run by the pre-push hook) and the stop hook (`tools/hooks/stop.mjs`) pass a SIGTERM, SIGINT or SIGHUP they get on to the bundle they started, instead of dying and leaving the bundle and its checks running as orphans. Both now start the bundle asynchronously in its own process group, with handlers installed before the spawn. They pass the first such signal on, wait for the bundle to end (SIGKILL to its PID after 5 s), and only then end by the same signal; a shell reports 143 for SIGTERM, 130 for Ctrl-C, 129 for SIGHUP. Without a signal, every output byte and exit code is the same as before.

## Changes

- `tools/lib/sh.mjs`: new `runForwarding` beside `run`, which is unchanged. It returns `run`'s result as a promise: the same streams, the same `out`, code 124 with the same note on timeout, and the same note for a killed child. A spawn error reads `spawn <cmd> ENOENT` instead of `spawnSync <cmd> ENOENT`, and there is no `maxBuffer` limit. It installs SIGINT, SIGTERM and SIGHUP handlers before the spawn and removes them once the child has ended. The first signal is passed on to the child's PID; later ones are not, because a second delivery can end the bundle by default while it is still ending its checks. 5 s after the first signal the child gets SIGKILL. The result then carries `signal`, and `code` = 128 + the signal's number. The child starts `detached` (its own process group and session), so a Ctrl-C to the terminal's group reaches it only once, through the launcher. New `raise(signal)` ends the launcher by that signal once stdout and stderr are flushed.
- `tools/lib/bundle.mjs`: `runBundle` takes `options.signals` and then runs the bundle through `runForwarding`. `bundleCheck` and the checks still use the synchronous `run`.
- `tools/gate/launch.mjs`: the command line runs with `signals: true`. On a signal it prints what the bundle printed, then `gate: ended by SIGTERM, passed on to \`node tools/vendor/aletha.mjs gate run\`; no verdict` on stderr, and ends by the signal. Without the option, `launch` stays synchronous, because the existing in-process test calls it that way and had to stay unchanged.
- `tools/hooks/stop.mjs`: when a signal ends it, the hook prints nothing (no block, no release, nothing on stderr) and ends by that signal. Without a signal, block, hand-over, release, the fail-closed block, exit 0 and its own 170 s timeout are unchanged. The usage comment at the top says so.
- Tests: `tools/lib/sh.test.mjs` checks four cases: the same results as `run`; a passed-on SIGTERM; SIGKILL to a child that does not end on SIGINT once the grace (an AbortSignal the test aborts on that same SIGINT) ends, checked by PID; and a SIGHUP raised as `spawn` is entered, before the child has a PID, which is still passed on and leaves nothing. `tools/gate/launch.test.mjs` checks a SIGTERM through the launcher, and a SIGINT to the pre-push hook's process group that reaches the bundle exactly once. `tools/hooks/stop.test.mjs` checks that on a SIGTERM the hook prints nothing, not even the verdict the bundle printed, and ends by SIGTERM, and that the bundle got the signal. Every signal is raised by event from a stand-in, never after a wait.
- `tools/lib/bundle-callers.test.mjs`: three pins recomputed because their text changed. `launch` in `stop.mjs` now returns a promise and passes the `signals` option. The head of `stop.mjs` changed in its usage comment and in the `raise` import. `runBundle` in `bundle.mjs` now chooses the runner. The `bundleArgs` pin, the call texts, the allow-list and the name counts are unchanged.
- `docs/architecture/one-command.md`: one paragraph on the launchers' signal behaviour.

## After merge

none

## Risks and deviations

- Measured on macOS in `with-copy.mjs --git` copies, with a gate whose one check holds on a FIFO (P1, P2).
  - Before the fix, a signal to the launcher's PID ended the launcher at once (143 for SIGTERM, 130 for SIGINT). The bundle (parent PID 1), the check's shell and its `cat` kept running, for `launch.mjs`, `stop.mjs --harness omp` and the pre-push hook.
  - After the fix, no case leaves anything running, checked by PID: SIGTERM, SIGINT and SIGHUP to the PID of `launch.mjs` and of `stop.mjs` (143, 130, 129), SIGTERM to the pre-push hook's PID (143), SIGINT to the pre-push hook's process group as a terminal sends it (130, three runs), and SIGTERM to the stop hook's group (143).
- What omp's hook wrapper sees, measured with a copy of its `spawnSync` call using a 3 s timeout instead of 180 s:
  - Before the fix: `status null`, `signal SIGTERM`, `error "spawnSync node ETIMEDOUT"`, empty stdout, and the bundle and its check still running.
  - After the fix: the same `status null`, `signal SIGTERM`, error and empty stdout and stderr, and nothing left running.
  - `.omp/hooks/pre/aletha.ts` reads no verdict in either case. On a fresh stop it holds the session with `The Aletha stop gate (tools/hooks/stop.mjs) gave no verdict: spawnSync node ETIMEDOUT`; on a continuation it lets the session end, as before.
  - The hook prints nothing on purpose: `spawnSync` closes the hook's pipes when it times out. An earlier version that wrote one line to stderr failed there with EPIPE and ended with exit 1 instead of the signal.
- Found while measuring: the first version did not detach the bundle. A Ctrl-C to the pre-push hook's process group then reached the bundle twice, once from the terminal and once from the launcher. The second SIGINT could end the bundle by default while #217's handler was still killing the check's group, which left the check and its `cat` running in 2 of 6 runs. With the bundle in its own group, and only the first signal passed on, this happened in 0 of 11 runs. A test now counts the SIGINTs that reach the bundle (exactly 1). On `main` (before the fix) a group SIGINT left nothing, because the launcher did not pass it on.
- The detached bundle runs in its own session, without a controlling terminal. Neither it nor its checks read from a terminal (stdin is a pipe), so the gate behaves the same. A SIGKILL to the launcher cannot be handled: it now leaves the bundle running even when it is sent to the launcher's whole group, while before a group SIGKILL also reached the bundle.
- A bundle that does not end within 5 s of the passed-on signal gets SIGKILL to its PID only. Its checks lead their own process groups, which only the bundle ends, so in that case they keep running. The ticket asks for exactly this, and the bundle on `main` (#217) ends its checks on SIGTERM, SIGINT and SIGHUP well within 5 s. The 5 s are `GRACE_MS` in `tools/lib/sh.mjs`, and they delay a harness that waits for the hook only when the bundle ignores the signal.
- Without a signal, both launchers' outputs were compared byte for byte, before and after, in a scratch copy. 17 cases, no differing byte:
  - `pnpm gate`: green, red, `--durations`, `--help`, a refused `--only`, a value flag without its value, and a missing bundle.
  - The pre-push hook: green and red.
  - The stop hook for Claude Code and omp: block, continuation, hand-over round, release, a usage error, green, and a missing bundle.
- The launchers' test files pass with their existing tests unchanged (P3).
- P1 and P2 were first captured before the fix with `--expect-exit 1 --expect-output '^still running: 3$'` (commit `0483ba73`), then captured again after the fix under the same ids. The before transcripts are in that commit.

## Untested until merge

- Everything above ran on macOS only. Linux differs in how signals to process groups and sessions are delivered and in how zombies are reaped. `gate-exec` runs the new tests there once GitHub Actions runs again (after 2026-12-01). P1 and P2 use `ps -o stat=,ppid=,pid=,pgid= -p`, `mkfifo` and `read`, which plain Ubuntu has. A killed process that stays a zombie until it is reaped counts as gone.
- How Claude Code ends a stop hook that runs over its 180 s was not measured: which signal, and whether to the PID or the group. The measured omp case and the group case above cover the two likely forms.
