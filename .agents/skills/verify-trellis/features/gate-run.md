---
covers:
  - "packages/core/src/gate-config*"
  - "packages/cli/src/gate/run*"
last_verified: 2026-11-21
status: verified
---

# gate run

## Sub-features

- Reads the gate config `.trellis/gate.json` in the working directory, or the file given with
  `--config <path>` (relative to the working directory):
  `{ "schema": 1, "checks": [{ "id": "<kebab-case>", "run": "<shell command>", "fix": "<text>" }] }`,
  `fix` optional. At least one check, unique ids, no unknown keys, `run` and `fix` not blank and
  without a NUL byte. The schema is `parseGateConfig` in `packages/core/src/gate-config.ts`.
- Runs every selected check in file order with `/bin/sh -c` in the working directory, stderr
  interleaved into stdout, with `NO_COLOR=1` and `FORCE_COLOR=0` added to the inherited
  environment. A check is green on exit 0; every check runs, also after a red one.
- `--only a,b` runs only the named checks, still in file order; ids are trimmed and empty entries
  dropped.
- Report on stdout, Stage 0's layout (`tools/gate/run.mjs`): one line per check (`✔ id` or
  `✖ id`); then for each red check a blank line, `✖ id`, its output with ANSI codes stripped, CRLF
  normalised and trimmed, capped at 40 lines plus
  `… <n> more lines (run the check alone to see all)`, `(no output)` when empty, and
  `fix: <text>` when the check has one; then a blank line and `gate: GREEN` (exit 0) or
  `gate: RED (<ids>)` (exit 1).
- A check that cannot start (the shell cannot be spawned, for example in a working directory that
  no longer exists) is red with `cannot run: <error>`; one killed by a signal is red with
  `killed by <signal>` after its output. A check whose output exceeds 256 MiB is stopped by Node
  and also reads `cannot run: spawnSync /bin/sh ENOBUFS`, after the output captured so far.
- Refusals on stderr, exit 1, nothing run: no config file
  (`gate: no config at <path>; create it or pass --config`); an unreadable, non-JSON or invalid
  file (`gate config invalid: <path>`, then one indented line per problem, `<key.path>: <message>`
  for schema issues, a duplicate id naming both indexes); an `--only` list with an unknown id or
  no id (`unknown check id(s): <ids or (none given)>; valid: <ids>`).
- `packages/cli/src/gate/index.ts` exports the runner for the `hook` module:
  `runGate(configPath, { cwd, only, env })` returns `{ report, green }` and throws `GateRefusal`
  with the refusal text.

## How to get to it (user POV)

Write `.trellis/gate.json` with the repo's checks, then run `trellis gate run` from the repo root
(`trellis gate run --only lint,test` for a subset). During development the command is
`node packages/cli/src/bin.ts gate run`. A user sees one line per check and `gate: GREEN`, or the
output and fix of each red check and `gate: RED (<ids>)`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs gate-run`. It copies `fixtures/gate/`
(`green.json` with `always-green`; `red.json` adding `always-red`, which prints `red on purpose`,
exits 1 and has `fix: make it green`; `invalid.json`, whose second check has no `run`) into a
`trellis-verify-*` temp directory and asserts the whole output and exit code of: the green report;
the red report; the refusal of `invalid.json` naming `checks.1.run`; the refusal without a config;
with `red.json` copied to `.trellis/gate.json`, `--only always-green` green and
`--only always-red,always-green` in file order; `--only nope` and `--only ,` refused. Last it writes
`edges.json` into the copy and asserts its exact report: a check that reads a file in the working
directory is green, a check printing `NO_COLOR` and `FORCE_COLOR` shows `10`, ANSI codes, CRLF and
stderr arrive cleaned and in order with the check's `fix:`, 45 lines are cut to 40 plus
`… 5 more lines`, a silent red check shows `(no output)`, and a shell killed by `SIGKILL` shows
its output and `killed by SIGKILL`.

## Gotchas

- A check that cannot start cannot be produced through the CLI, whose working directory always
  exists; `packages/cli/src/gate/run.test.ts` covers it through `runGate` with a missing `cwd`.
- No check is ever skipped yet, so the report has no `– id (reason)` lines; they come with
  `--changed` and built-in checks (#20).
- There is no timeout: a check that never ends keeps the gate running.
- Commands are shell text: a `node -e` script in a fixture is wrapped in double quotes, so it must
  not contain `$`, `"` or a backtick. Fixture commands use `node -e` so they behave the same on
  macOS and Linux.
- Adopting repos list `.trellis/gate.json` in `protectedPaths`; this repo keeps Stage 0's
  `tools/gate/run.mjs` until #25 and has no `.trellis/gate.json`.
