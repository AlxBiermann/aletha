## Summary

#369 asks that `trellis verify drive` owns the processes a generated verify skill starts, so no server outlives a run, and that `trellis verify cleanup` cleans up after a run that was killed. A skill now starts its app with `ctx.start("node", ["serve.mjs"], { ready: /…/ })`: the CLI starts it in a process group of its own, waits for the ready line (never a fixed sleep), and stops the whole group at `stop()` and at every end of a run. A run killed with SIGKILL leaves a record in its temp dir that `trellis verify cleanup` uses to stop exactly those processes, never anything picked by name or by PID alone.

## Changes

- `ctx.start(command, args, { cwd, env, ready, timeout })` starts a process group, records it before the call returns, waits for a line matching `ready` and resolves to `{ match, output, stop }`; the transcript shows blocks such as `## start node` and `## stop node`. A process that exits first fails with, for example, `node exited 3 before it was ready`, one that stays silent with `node not ready after 3 s` (default timeout 60 s), each with its last 20 output lines.
- `stop()` and the end of every run (pass, failed check, thrown error, `process.exit`) send SIGTERM to the group and SIGKILL to whatever of it still runs 5 seconds later, members included when the leader exits first; the run's `--timeout`, Ctrl-C, SIGTERM and SIGHUP to the CLI kill the group at once. A grandchild in the group goes with it. `cwd` must be a folder inside the app's root.
- Every run's temp dir now holds `.trellis-verify-processes.json`: the skill, the CLI's PID and start time, and each process group the run started with its leader's start time (from `ps`).
- New `trellis verify cleanup [--dry-run]`: for runs of the given skill whose CLI is gone, it stops each recorded group whose leader is still the same process (PID, group and start time) and removes the dir; it prints one line per group and dir, sorted, then a count such as `verify cleanup: stopped 1 process group(s), removed 1 temp dir(s)`. `--dry-run` only lists.
- It never touches a dir without the marker or record, of another skill, reached through a symlink, or owned or writable by another user (`/tmp` is shared on Linux), nor a process whose start time differs by more than 2 seconds from the recorded one.
- Fixtures: the counter app gets `serve.mjs`, `verify-ok` starts it with `ctx.start`, the new skill `verify-slow` waits for a line that never comes, and `processes/app-process.mjs` is a stand-in server for the tests.
- The `verify-drive` driver and map of `verify-trellis` cover the new blocks, both timeouts and a run killed with SIGKILL that `cleanup` cleans up; `docs/architecture/verify-skill.md` has a section on it.

## After merge

none

## Risks and deviations

- A process that leaves its group for a session of its own (a server that daemonizes) cannot be stopped: neither the run nor `cleanup` kills by PID or name. When it keeps the output pipe open, the stop block says so after a second 5-second grace. Skills must start servers in the foreground; the docs and the map say so.
- `cleanup` reaches a group only while its leader still runs; members left behind by a leader that already died are left alone, because the group id alone does not prove they are the run's.
- `cleanup` only knows dirs written by this version: older `trellis-verify-*` dirs (only a marker) stay to `drive.mjs cleanup`. That script still deletes any marked dir whose owner is gone, so running it before `trellis verify cleanup` would drop the record of a killed run; it is a protected file outside this ticket's scope, filed as #431.
- Readiness is a line of output matching `ready`, as the ticket specifies; a line counts once its newline arrived.
- The ticket's Scope was widened before `start` by `packages/core/src/verify-skill-run*` for the two new calls of the run contract and the pure cleanup rule; `packages/cli/src/verify-skill/run.test.ts` changed one case because the fixture `app.mjs` changed.
- Every run, `doctor` included, now writes one temp dir and calls `ps` once per process group it starts; each stop of a started process also lists the whole process table with `ps -A` once, or twice when the grace runs out (a few milliseconds each). If the record cannot be written, the run fails once with the reason.
- After a signal to the CLI or after `verify cleanup`, a killed server can stay a zombie for a moment until the system reaps it. The tests then assert that it holds nothing any more (a connection it held is closed by the kernel, its port is free), not that its PID is gone; where the runner itself reaps the process (every run that ends by itself) they assert the PID is gone.

## Untested until merge

- Everything ran on macOS only: no Linux runner has run any of it (no Actions minutes until 2026-12-01). Linux differs in process groups and zombie handling, in `ps` (procps prints `lstart` from the boot time, hence the 2-second tolerance) and in signal and pipe timing. Only macOS has run `packages/cli/src/verify-skill/start.test.ts` (the `ctx.start` waits, the stops and every end case of a drive), `packages/cli/src/verify-skill/cleanup.test.ts` (ownership, pid reuse, the SIGKILLed run), `packages/core/src/verify-skill-run-processes.test.ts`, the changed `packages/cli/src/verify-skill/run.test.ts`, and the proofs P1 to P7.
- P1 and P2 and the browser cases of P7 start a headless Chromium through Playwright, as the `drive-web` proofs do.
