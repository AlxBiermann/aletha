---
covers:
  - "packages/cli/src/usage/**"
last_verified: 2026-12-22
status: verified
---

# usage record

## Sub-features

- `aletha usage record [--since <date-time>] [--allow-none]`, on a ticket branch, appends the
  token usage of every Claude Code, omp and Codex session of the work tree, omp and Codex subagent
  sessions included, to the ticket's usage file (`docs/architecture/usage.md`, #640, #764): one stdout line
  `usage record: <n> sessions since <ISO time> read into <usage file>`. No session is a stderr
  warning and exit 1, exit 0 with `--allow-none`.
- Codex (#1208): the files `rollout-*.jsonl` and `.jsonl.zst` under `<CODEX_HOME or
~/.codex>/sessions/` whose header (the first line, the only one unpacked for it) has the work tree's top level as
  `cwd`; the counts are the rises
  of Codex's cumulative totals per model, without money. A file whose counts contradict each other,
  or whose own part cannot be told from its parent's, records nothing and is named on stderr.
- Cursor is not measured: where Cursor's Aletha stop hook is wired, in the work tree or the home
  folder, the stderr line
  `usage record: Cursor sessions are not measured: Cursor documents no file with their token counts`.
- **Staging path (#1126).** A command that dispatched an advisory call (#1124) hands its usage
  over through `bindAdvisoryUsage({ cwd, env, home })` of the usage entry
  (`packages/cli/src/usage/index.ts`, also exported by the package entry). It binds the work tree,
  the state root and policy, the ticket of the checked-out branch and that branch's instance (its
  oldest reflog entry) and returns `{ issue, stage }`, or null when there is no such context
  (detached HEAD, no ticket branch, no usable policy, no reflog): unattached, nothing written.
  `stage(call)` takes #1124's fields without `schema` and `issue` and answers `staged`, `invalid`,
  `conflict` (the call ID is staged with other data) or `failed` (the storage refused).
- A staged call is one private file `<call ID>.json` in
  `<state root>/.aletha/.cache/usage/pending/<binding>/`: `<binding>` is the sha256 of work tree,
  branch, branch instance and ticket; the file holds that binding with the policy's `usage` at
  capture, then the call's validated usage-file line. No branch name, path or request is in it.
  Staging touches no usage file, no evidence and no review.
- **Import path (#1126).** `usage record` reads only the folder of its own binding, so another
  work tree, another ticket, a detached HEAD and a branch created again under an old name charge
  nothing. Each call the ticket's usage files do not hold is appended once, as the line of its
  validated fields with its call ID, time and measurement unchanged: to the bundle's
  `usage.jsonl`, or to the local usage file `.aletha/.cache/usage/<N>.jsonl` when the policy said
  `"usage": "local"` at capture or says so now. One stdout line per usage file that got calls:
  `usage record: <n> advisory calls imported into <usage file>`. A call is no session: the session
  count, the warning without a session and `--allow-none` stay as they are.
- A staged file is removed only once its call is in a usage file. A call already there with the
  same data (an import that ended before its cleanup, also across a policy change) adds no line
  and is removed. Left staged with a stderr line and exit 1: a file that is not exactly what this
  context stages (changed, another ticket's number, an extra key, a bad count, a copy from another
  binding, a symlink), a call ID recorded with other data, and every call when a usage file is
  invalid, a symlink or cannot be appended to. Left staged with a stderr line and no failure: a
  call dispatched before the recording window. No diagnostic names a field, a value or a system
  error of a staged file.
- Refused as before, importing nothing: off a ticket branch, without a usable policy, without a
  reflog (unless `--since`), with a relative `ALETHA_HOME`.

## How to get to it (user POV)

In a ticket's work tree, right before its last commit, run `aletha usage record` (this repo's
`ship` runs `usage record --allow-none`). During development the command is
`node packages/cli/src/bin.ts usage record`. A user sees the session line, then one line per usage
file that got advisory calls, and on stderr what was left out. No command stages a call yet: the
staging operation has no caller until a command binds it to the decision client (#1133).

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs usage-record`. It builds temp
repositories from `fixtures/hook/repo` (branch prefix `bot/`, the cache ignored), each on
`bot/7-probe` created at a fixed date, and runs the real CLI with an empty temp `HOME`, so no
harness is installed. The three calls of `fixtures/advisory-usage/pending.jsonl` (two equal
measurements under different IDs, one call without a measurement) are staged through
`bindAdvisoryUsage`. It asserts exit code, stdout and stderr exactly, then `git status`, the usage
files' bytes and the number of staged files:

- default policy: after capture the work tree is clean with three staged files;
  `usage record --allow-none` exits 0 with `0 sessions`, `3 advisory calls imported` and the
  no-session warning, the bundle's usage file is the only new path and holds the three lines; the
  same three calls staged again (three staged files) and a second run print no import line, leave
  the file byte for byte the same and no staged file;
- `"usage": "local"`: the three lines are in `.aletha/.cache/usage/7.jsonl`, no bundle file
  exists and `git status` is empty;
- off a ticket branch: a call staged on the ticket branch, then on `main` two captures answer
  `unattached`, the command exits 1 with `main is no ticket branch (bot/<N>-…)` and empty stdout,
  no usage file exists and the one staged file is still there.

The cases the drive does not reach (other work trees, a branch created again, the window, each
refusal, concurrent producers, the local folder) are in
`packages/cli/src/usage/advisory.test.ts`; the session scans are in `record.test.ts`,
`subagents.test.ts` and `codex-sessions.test.ts` (the synthetic `fixtures/usage/codex/`).

## Gotchas

- The window starts at the branch's oldest reflog entry, and git stamps that entry with the
  committer date: create a scratch branch with `GIT_COMMITTER_DATE` before the fixture's call
  times, or every call is "before the recording window".
- `git rev-parse --show-toplevel` prints the real path: on macOS a temp folder under `/var` is
  `/private/var`, and the no-session warning names that one.
- The session scan reads `<HOME>/.claude`, `<HOME>/.omp` and `<HOME>/.codex`: give the CLI an empty `HOME`, and
  drop `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `ALETHA_HOME`, or the run depends on the machine.
- A driver cannot resolve `@aletha/core`: the expected usage-file lines are built by hand in
  #1124's key order (`schema`, `callId`, `issue`, `at`, `provider`, `measurement`, `model`,
  `input`, `output`).
- The fixture repository has no `.gitignore`: without `.aletha/.cache/` in `.git/info/exclude`,
  `git status` lists the staged files.
- #1231 added `namedSession`, with which `correct session` finds the one session a person names.
  It opens no other session; what `usage record` reads and prints is unchanged.
