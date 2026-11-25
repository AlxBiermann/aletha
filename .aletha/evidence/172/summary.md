## Summary

The ticket asked for the product's gate runner: a repository lists its checks as shell commands in `.trellis/gate.json`, and `trellis gate run` runs them and prints one report in the same layout as this repo's own `pnpm gate`. It is the runner the stop-hook adapters of #20 will call. Nothing changes for how this repo is gated: `pnpm gate` still runs the Stage 0 script `tools/gate/run.mjs` until #25 switches it, and this repo has no `.trellis/gate.json` yet.

## Changes

- New contract file `.trellis/gate.json`: `schema` 1 and a list of checks, each with a kebab-case `id`, a shell command `run` and an optional `fix` hint. At least one check, unique ids (a duplicate names both positions), no unknown keys; beyond the ticket, `run` and `fix` must not be blank or contain a NUL byte. The schema lives in `@trellis/core`.
- New command `trellis gate run [--config <path>] [--only a,b]`: runs every selected check in file order with `/bin/sh` in the working directory, colour turned off, and exits 0 when all are green, 1 otherwise.
- The report matches Stage 0: one line per check, then each red check's output (colour codes removed, at most 40 lines, `(no output)` when silent) and its `fix:` line, then `gate: GREEN` or `gate: RED (<ids>)`. A check that cannot start or is killed by a signal is red with the reason.
- The command refuses, without running anything, a missing config, an invalid one (naming each key path) and an `--only` list with an unknown or no id.
- The runner is also exported as a function for the stop-hook module that comes next.
- The `verify-trellis` skill gets a `gate-run` feature map and driver; the `gate-codeowners` and `gate-protected-paths` maps now cover only their own files plus the shared `gate/index.ts`. `docs/architecture.md` lists the new contract file.

## After merge

none

## Risks and deviations

- No check is ever skipped in this slice, so the report never shows the `– id (reason)` line the ticket's layout mentions; skips come with `--changed` and built-in checks in #20.
- There is no timeout: a check that never ends keeps the gate waiting. The 2-minute budget is part of #20.
- The exported runner reports a refusal by throwing `GateRefusal` (its message is the refusal text) rather than returning it, so `{ report, green }` always means checks ran.
- A check that cannot start reads `cannot run: <Node's error>` (for a missing working directory `cannot run: spawnSync /bin/sh ENOENT`); the CLI cannot produce that case, the unit tests cover it. A check printing more than 256 MiB is stopped by Node and reads the same way (`cannot run: spawnSync /bin/sh ENOBUFS`); this is documented in the feature map, not tested.

## Untested until merge

none
