## Summary

Ticket #383 asked for the product's `trellis gate run --fix`. It does what Stage 0's `pnpm gate --fix` does today, so `pnpm gate` can move to the product (#247) without losing the command. A check in a gate config can now say how to repair itself: an `autofix` shell command. `trellis gate run --fix` runs those commands first, in file order, and then runs the checks as usual. Without `--fix` nothing changes: no fix runs and the report is byte for byte the same. This repo's own `.trellis/gate.json` is unchanged; its `format` and `lint` rows get their `autofix` in #385.

## Changes

- Gate config: a `run` check may carry `autofix`, a shell command that must not be blank or contain a NUL byte. On a built-in check (`use`) it is refused with `checks.<i>.autofix: not allowed with use; only a run check has an autofix command`.
- `trellis gate run --fix` first runs the `autofix` of every check that `--only` and `--phase` select, in file order, in the working directory, with the same environment and process-group handling as the checks. A fix's exit code and output are ignored, as in Stage 0: a fix that fails shows up as the red check after it. The report, the last line and the exit code come from the checks alone.
- The time budget starts with the first fix. A fix still running when the budget ends is killed with its whole process group and no check runs. Its check is red with `not run: its autofix timed out after the gate's budget of <n> s`, and every other check is red as not run.
- `--fix` together with `--root` is refused before anything runs, with `gate: --fix writes the tree it judges; run it without --root`: a judge never writes the tree it judges.
- `--fix` when no selected check has an `autofix` (for example `--only test --fix`, or this repo's config today): the report and exit code stay the same, and one line on stderr says `gate: --fix: no selected check has an autofix command; nothing was repaired`.
- `--fix` with `--changed`: the `autofix` of every selected check runs in full, also of a check `--changed` then skips. The changed files are listed before the fixes run.
- The `gate-run` feature map and driver, `docs/architecture/gate-runner.md`, and the new fixtures `fixtures/gate/fix.json` and `fixtures/gate/autofix-use.json` cover the new key and flag.

## After merge

none

## Risks and deviations

- The ticket says the fixes print nothing into the report. That still holds for a fix's own output. But a fix that hangs past the budget now gives its check its own reason line and fix line (`make the autofix faster or raise "budgetSeconds" (or pass --budget <s>)`). Without that line, a hanging fix would only show as "budget spent" on every check, and you could not tell which command hung.
- The stop hook (`trellis hook stop`) never passes `--fix`. It builds its own options, which do not include `fix`, and its code is unchanged.
- This repo's gate still runs Stage 0 (`node tools/gate/run.mjs`) until the promote (#384) and the switch of `pnpm gate` (#385). Until then, `--fix` exists only in `node packages/cli/src/bin.ts gate run`.

## Untested until merge

- The tests and proofs ran on macOS only, with a scrubbed environment (`CI=true`, no GitHub token). The Linux runner of `gate-exec` will first run them after Actions is back (2026-12-01), including the hanging-fix test that waits until the killed `sleep 300` is gone.
