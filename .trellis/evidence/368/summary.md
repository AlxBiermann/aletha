## Summary

V-1 (#14) asks that the CLI, not the generated code, runs a `verify-<app>` skill and decides whether a feature passed. This PR adds `trellis verify list`, `trellis verify doctor` and `trellis verify drive <feature>`: a generated skill (`app.mjs` with `doctor` and `launch`, one driver per feature) now runs end to end without a runner of its own, and its last line `verify drive <feature>: ok` or `verify drive <feature>: failed` comes from the CLI only. The fixture skill `fixtures/verify-skill/verify-ok/` drives a small counter page in a real headless browser.

## Changes

- `trellis verify list` prints one `<id>\t<status>` line per feature map, sorted by id; `doctor` checks the exports of `app.mjs` and every driver, each missing one with its fix, then runs the skill's `doctor(ctx)`; `drive <feature>` runs doctor, `launch`, the driver and `stop()`, closes the browser session and removes the run's temp dirs.
- All three take `--skill <dir>` and `--root <dir>` (defaults: the root's only `.agents/skills/verify-*/` folder, the working directory) and refuse a skill that `trellis verify lint` refuses, an unknown feature (naming the known ones), and a root without a skill.
- The skill's code runs in a child process (the CLI started again as the hidden `trellis verify host`) that leads its own process group, with a minimal environment without tokens; its `ctx` calls (`trellis`, `run`, `fail`, `tempDir`) are executed and checked by the CLI process, which records every failure when it happens.
- The verdict needs no recorded failure, every step reported resolved, the child's end message and exit code 0: a driver that catches a failed check, prints `verify drive counter: ok` itself or ends the process with exit 0 still fails. Everything the skill and its commands print is shown behind `| `, so only the CLI writes lines at column 0.
- `--timeout <seconds>` (default 300) bounds a run: its processes are killed and it fails with `✖ timeout: no verdict after <s> s`.
- The run contract (child messages, `expect`, verdict, transcript text) lives in `packages/core/src/verify-skill-run.ts`; the lint's features carry their map's `status`.
- Fixtures `fixtures/verify-skill/app/` and `app-broken/`, a drivable `verify-ok` skill, the `verify-drive` driver and feature map of `verify-trellis`, and the runner and `ctx` contract in `docs/architecture/verify-skill.md`.

## After merge

none

## Risks and deviations

- The ticket left timeouts to #369; this PR already has `--timeout` with the failure line #369 names (`✖ timeout: no verdict after <s> s`), because the run's child process needs a budget from the start. #369 keeps `ctx.start` and `verify cleanup` and registers its processes in the same place (`RunResources` in `process.ts`).
- The process-group code (`killGroup`, signal handlers, an `AbortSignal` budget) is a third copy of the one in `gate/run-exec.ts` and `correct/propose-run.ts`; this ticket's Scope does not reach those files, so #332 now names it as a third caller (comment on #332).
- `ctx.tempDir()` returns a promise (the CLI process creates and owns the dir). The browser session is closed after every run that got to `launch`; a failed close fails the run only when it drove the browser through `ctx.trellis`, so a skill without Playwright needs none. A run ended by Ctrl-C leaves the session to Playwright's 15-minute idle timeout.
- The guard is against output and mistakes, not against skill code written to defeat the runner inside its own process: `process.send` and `process._send` are gone before the skill's code loads, but code that digs deeper into Node internals could still forge its step reports; it cannot take back a failure the CLI recorded.
- The ticket's Scope line for core was widened before `start` to `packages/core/src/verify-skill*`: the run contract is a new file `verify-skill-run.ts`, re-exported from `verify-skill.ts`, so `core/src/index.ts` stays unchanged and `verify-skill.ts` stays under 400 lines.

## Untested until merge

- Proofs and tests ran on macOS only; the Linux runner of `gate-exec` has not run them (no Actions minutes until 2026-12-01). Linux differs in process-group and pipe timing; the runner waits for each process's pipes to close after its exit instead of relying on that timing.
- P1, P2, P3 and P11 start a headless Chromium through Playwright, as the `drive-web` proofs do; on the runner they need the browser installed by the exec job.
