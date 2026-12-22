---
covers:
  - "packages/core/src/smoke-result*"
  - "packages/cli/src/factory/smoke*"
  - "packages/cli/src/verify-skill/verified.ts"
last_verified: 2026-12-22
status: verified
---

# factory smoke

## Sub-features

- `aletha factory smoke --results <file> [--seconds <n>]` measures the checked-out commit: each check of the phase `exec` in `.aletha/gate.json` (step `gate:<check>`), then every feature of the repository's verify skill with a recorded pass (`verify drive`). A red step runs once more.
- The result file is strict JSON: the run, the commit, per step the outcomes `pass`, `fail` or `unmeasured`, and when the first step was red. `factory revert` reads it as untrusted.
- Red: a step failed twice. Flaky: it passed the second time; exit 0. Not measured: the time ran out (240 seconds by default), a step could not start (missing program, failed doctor) or was killed, or there was nothing to run; exit 1 and never a reason to revert.
- Without a verified feature it says that only the checks guard the main line.

## How to get to it (user POV)

It is the first job of the workflow `aletha factory workflow revert` prints. By hand: `aletha factory smoke --results smoke.json` in the root of the repository. During development the command is `node packages/cli/src/bin.ts factory smoke`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-smoke`. In a scratch repository: nothing to run; then the fixture app with a gate of one test and a verify skill whose one feature is driven with `--record`: green; a test that fails once, a flake; a broken page, whose feature fails twice; a runner without the program of the gate and with a failing doctor, not measured. After each run it compares the steps in the file. No browser is needed.

## Gotchas

- Only features with a run record of the current files count: a changed driver without a new `verify drive --record` is not driven.
- The gate and the features get the minimal environment of `aletha verify`: no token reaches them.
- The time limit is tested with a clock of its own in `packages/cli/src/factory/smoke.test.ts`.
