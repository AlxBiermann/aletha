---
covers:
  - "packages/core/src/gate-config*"
  - "packages/cli/src/gate/run*"
last_verified: 2026-11-22
status: verified
---

# gate run

## Sub-features

- Reads the gate config `.trellis/gate.json` in the working directory, or the file given with
  `--config <path>` (relative to the working directory):
  `{ "schema": 1, "budgetSeconds": <n>, "checks": [{ "id": "<kebab-case>", "run": "<shell command>", "fix": "<text>", "files": ["<glob>"], "changed": "<shell command with {files}>" }] }`;
  `budgetSeconds`, `fix`, `files` and `changed` optional. At least one check, unique ids, no
  unknown keys, `run`, `fix` and `changed` not blank and without a NUL byte; `files` at least one
  glob with only `*`, `?` and `**` (`{`, `}`, `[`, `]`, `!` refused); `changed` must contain
  `{files}` and needs `files`; `budgetSeconds` a whole number ≥ 1 (default 120). The schema and
  the pure planning (`planCheck`) are in `packages/core/src/gate-config.ts`.
- Runs every selected check in file order with `/bin/sh -c` in the working directory, stderr
  interleaved into stdout, with `NO_COLOR=1` and `FORCE_COLOR=0` added to the inherited
  environment. A check is green on exit 0; every check runs, also after a red one.
- `--only a,b` runs only the named checks, still in file order; ids are trimmed and empty entries
  dropped.
- `--changed [--base <ref>]` (base default `refs/remotes/origin/main`): the changed files are
  those `git diff --name-only -z --no-renames --diff-filter=d <merge base of base and HEAD>`
  lists (committed and uncommitted, deletions left out, a rename under its new name) plus untracked
  files that are not ignored, sorted, relative to the work tree's top level. Per selected check: no
  `files` → `run`; no changed file matches its `files` (case sensitive, the `agentPaths` matcher
  of `policy-paths.ts`) → skipped, `– <id> (no changed files)`; matches with `changed` → `changed`
  with every `{files}` replaced by the matching files, sorted, space-separated, each single-quoted
  (`'` written `'\''`, a leading `-` prefixed `./`); matches without `changed`, or a `changed`
  command longer than 64 KiB (Linux refuses a `/bin/sh -c` argument over 128 KiB), → `run`. The
  files reach a check only through `{files}`. `--only` selects first, `--changed` then decides.
- Budget: the whole run gets `budgetSeconds`, or `--budget <s>` (digits only, ≥ 1), from the start
  of the first check. Each check runs as its own process group; one still running when the budget
  ends gets `SIGKILL` on the group and is red with its output so far,
  `timed out after the gate's budget of <n> s` and
  `fix: make the check faster, narrow it with "files" and "changed", or raise "budgetSeconds" (or pass --budget <s>)`
  instead of its own fix; every later check is red with
  `not run: the gate's budget of <n> s was spent` and no fix line. When a check's shell exits,
  whatever it left running in its process group is killed too, and the result is taken at most
  500 ms later, so a process that left the group and holds the output pipes does not keep the gate
  waiting. A SIGINT, SIGTERM or SIGHUP to the gate while a check runs kills the check's group
  first, then ends the gate by the same signal.
- Report on stdout, Stage 0's layout (`tools/gate/run.mjs`): one line per check (`✔ id`, `✖ id`,
  or `– id (reason)` for a skip); then for each red check a blank line, `✖ id`, its output with
  ANSI codes stripped, CRLF normalised and trimmed, capped at 40 lines plus
  `… <n> more lines (run the check alone to see all)`, `(no output)` when empty, then the runner's
  reason line if any (never cut by the cap; alone when the check printed nothing), and
  `fix: <text>` when there is one; then a blank line and `gate: GREEN` (exit 0, also when every
  check was skipped) or `gate: RED (<ids>)` naming the red checks (exit 1).
- A check that cannot start (for example in a working directory that no longer exists) is red with
  `cannot run: <error>`; one killed by a signal is red with `killed by <signal>`; one printing more
  than 256 MiB is stopped (its group killed) and red with `stopped: printed more than 256 MiB`.
- Refusals on stderr, exit 1, nothing run: no config file
  (`gate: no config at <path>; create it or pass --config`); an unreadable, non-JSON or invalid
  file (`gate config invalid: <path>`, then one indented line per problem, `<key.path>: <message>`
  for schema issues, a duplicate id naming both indexes); an `--only` list with an unknown id or
  no id (`unknown check id(s): <ids or (none given)>; valid: <ids>`); a bad `--budget`
  (`gate: --budget must be a whole number of seconds, at least 1, not <value>`); `--base` without
  `--changed`; and for `--changed`: no git work tree, a working directory below its top level, a
  base that does not resolve to a commit (`gate: base <ref> does not resolve to a commit; run git fetch or pass --base <ref>`),
  no merge base, or a failing git listing.
- `packages/cli/src/gate/index.ts` exports the runner for the `hook` module:
  `runGate(configPath, { cwd, only, env, changed, base, budgetSeconds })` returns a promise of
  `{ report, green }` and rejects with `GateRefusal` carrying the refusal text.

## How to get to it (user POV)

Write `.trellis/gate.json` with the repo's checks, then run `trellis gate run` from the repo root
(`trellis gate run --only lint,test` for a subset, `trellis gate run --changed` for the files
changed since `origin/main`, `--budget 600` for more time). During development the command is
`node packages/cli/src/bin.ts gate run`. A user sees one line per check and `gate: GREEN`, or the
output and fix of each red check and `gate: RED (<ids>)`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs gate-run`. It copies `fixtures/gate/`
(`green.json` with `always-green`; `red.json` adding `always-red`, which prints `red on purpose`,
exits 1 and has `fix: make it green`; `invalid.json`, whose second check has no `run`;
`changed.json` with `docs` on `**/*.md`, whose `changed` prints its arguments one per line and
exits 1, and `code` on `**/*.ts`; `slow.json` with `budgetSeconds: 1`, `slow` waiting 30 s and
`after`) into a `trellis-verify-*` temp directory and asserts the whole output and exit code of:
the green report; the red report; the refusal of `invalid.json` naming `checks.1.run`; the refusal
without a config; with `red.json` copied to `.trellis/gate.json`, `--only always-green` green and
`--only always-red,always-green` in file order; `--only nope` and `--only ,` refused. Then it
writes `edges.json` into the copy and asserts its exact report: a check that reads a file in the
working directory is green, a check printing `NO_COLOR` and `FORCE_COLOR` shows `10`, ANSI codes,
CRLF and stderr arrive cleaned and in order with the check's `fix:`, 45 lines are cut to 40 plus
`… 5 more lines`, a silent red check shows `(no output)`, and a shell killed by `SIGKILL` shows
its output and `killed by SIGKILL`. Then `slow.json`: `slow` timed out after 1 s with the budget
fix, `after` not run. Last, in a second copy: `--changed` refused outside a git work tree; then,
made a git repo with `refs/remotes/origin/main` at its first commit, a changed `README.md` and an
untracked `it's a note.md` are printed by `docs` while `code` is skipped; a base that does not
resolve (`--base refs/remotes/origin/nope`) is refused.

## Gotchas

- A check that cannot start cannot be produced through the CLI, whose working directory always
  exists; `packages/cli/src/gate/run.test.ts` covers it through `runGate` with a missing `cwd`.
  The test file also proves that a timed-out check's background child, a finished check's
  leftover process, and the running check of a gate ended by SIGTERM are gone afterwards (by PID),
  and that a process that left the group does not hold the gate.
- A process that leaves the check's process group (`setsid`, a daemon) is out of the runner's
  reach: it outlives the check and the budget (the gate no longer waits for it). A SIGKILL to the
  gate cannot be handled, so it leaves the running check behind.
- `--changed` trusts the local `refs/remotes/origin/main`: moving that ref drops changes from the
  list and skips checks. It narrows a local stop gate; it is no merge decision, which CI's full
  gate makes.
- `--changed` must run from the work tree's top level: git lists names relative to it, and checks
  run in the working directory. A stop hook runs there anyway.
- The budget starts with the first check; reading the config and listing the changed files are not
  counted. Checks run one after another, never in parallel.
- Stage 0 has no `--changed`, budget or unrun checks. The parity test in `run.test.ts` compares a
  skipped check with a Stage 0 `skip` result and a timed-out and an unrun check with Stage 0
  `fail` results whose output is the reason line.
- Commands are shell text: a `node -e` script in a fixture is wrapped in double quotes, so it must
  not contain `$`, `"` or a backtick. Fixture commands use `node -e` so they behave the same on
  macOS and Linux.
- Adopting repos list `.trellis/gate.json` in `protectedPaths`; this repo keeps Stage 0's
  `tools/gate/run.mjs` until #25 and has no `.trellis/gate.json`.
