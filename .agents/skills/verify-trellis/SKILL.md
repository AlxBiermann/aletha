---
name: verify-trellis
description: Drive the Trellis CLI end to end from sources against temp copies of fixture repos and capture the run as evidence. Use when verifying, demoing, or capturing evidence for a `trellis` CLI command, or when a ticket touches a feature listed in features/README.md.
---

# Verify the Trellis CLI

Every command below runs from the repo root. Features and the source files they cover are listed in
`features/README.md`; each feature has one file there and one driver in `scripts/drive.mjs`.

## Launch

The CLI runs from sources with Node type stripping, no build step:

    node packages/cli/src/bin.ts <command>

Always run it inside a temp copy of a fixture repo under `fixtures/`, never against this repo's own
files: commands read and may later write `.trellis/` in their working directory. `drive.mjs` does
the copying for you; launch by hand only to explore, and then from a temp copy too.

## Doctor

    node .agents/skills/verify-trellis/scripts/drive.mjs doctor

Checks Node >= 24, that the CLI's dependencies are installed, that `trellis --version` exits 0, and
that the fixtures exist. Exit 0 means ready; otherwise each missing piece is printed with its fix
(usually `pnpm install`).

## Drive

    node .agents/skills/verify-trellis/scripts/drive.mjs <feature>

Drives one feature end to end: copies its fixtures, runs the real CLI in each copy, prints every
command with its output and exit code, and asserts the expected exit code and output. Any
unexpected result exits 1 and names the case. `drive.mjs list` prints the features with a driver.

A new feature gets three things in the same PR: a fixture under `fixtures/<area>/`, a driver in
`FEATURES` in `scripts/drive.mjs`, and a feature-map file in `features/` (format in
`features/README.md`). Set `last_verified` to the date of your drive run.

## Evidence

Capture the drive as the proof run for a ticket criterion:

    node tools/evidence.mjs run P3 "policy check accepts a valid and rejects an invalid policy" -- node .agents/skills/verify-trellis/scripts/drive.mjs policy-check

The transcript holds both the accepted and the rejected case. CI reruns the command from a clean
checkout, so it must not depend on anything outside the repo besides `pnpm install`.

## Cleanup

Every temp directory is created by `mkdtemp` under `os.tmpdir()` with the prefix `trellis-verify-`
and removed in a `finally`, also when a case fails. Leftovers from a killed run:

    node .agents/skills/verify-trellis/scripts/drive.mjs cleanup

Check that nothing is left:

    test -z "$(find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'trellis-verify-*')"

## Helpers

`scripts/drive.mjs` is dependency-free ESM (Node builtins only) and exports:

- `copyFixture(name)`: copies `fixtures/<name>/` into a fresh temp dir and returns its path.
- `withFixtures(names, callback)`: calls `callback(...dirs)` with temp copies, removes them after.
- `trellis(args, cwd)`: runs the CLI from sources in `cwd`, returns `{ code, out }`.
- `git(args, cwd)`: runs git in `cwd` with a fixed identity and without inherited `GIT_*`
  variables; throws on a non-zero exit.
- `initGitRepo(dir)`: commits everything in `dir` on `main`, then checks out branch `feature`.
- `commitChange(dir, paths)`: appends a line to each path and commits.
- `expectRun({ label, args, cwd, exit, includes })`: runs, prints the transcript, and fails the
  drive unless the exit code matches and the output contains every `includes` string.

Subcommands: `doctor`, `cleanup`, `list`, and one per feature.
