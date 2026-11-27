---
name: verify-aletha
description: Drive the Aletha CLI end to end from sources against temp copies of fixture repos and capture the run as evidence. Use when verifying, demoing, or capturing evidence for an `aletha` CLI command, or when a ticket touches a feature listed in features/README.md.
---

# Verify the Aletha CLI

Every command below runs from the repo root. Features and the source files they cover are listed in
`features/README.md`; each feature has one map file there and one driver file
`drivers/<feature>.mjs`, which the runner `scripts/drive.mjs` loads by name.

## Launch

The CLI runs from sources with Node type stripping, no build step:

    node packages/cli/src/bin.ts <command>

Always run it inside a temp copy of a fixture repo under `fixtures/`, never against this repo's own
files: commands read and may later write `.aletha/` in their working directory. `drive.mjs` does
the copying for you; launch by hand only to explore, and then from a temp copy too.

## Doctor

    node .agents/skills/verify-aletha/scripts/drive.mjs doctor

Checks Node >= 24, that every workspace link (a workspace package's name under
`packages/*/node_modules/`, such as `@aletha/core`) resolves into this repo, that the CLI's
dependencies are installed, that `aletha --version` exits 0, that every driver keeps the contract
and has its feature map and every map its driver, that `drivers/` holds nothing else, and that
each driver's fixtures exist. To read a driver's contract it imports it, so doctor runs every
driver's top-level code, like `drive.mjs <feature>` does for one; when a branch changes a driver
you have not read, run it in a copy (`scripts/with-copy.mjs`, under Helpers). Exit 0 means ready;
otherwise each missing piece is printed with its fix (usually `pnpm install`). A workspace link
that points out of the repo (left by a pnpm install in a copy that linked this repo's
`node_modules`) is not repaired by `pnpm install`, which reports "Already up to date"; doctor
prints the repair: remove the link, then
`pnpm install --frozen-lockfile --config.optimistic-repeat-install=false`.

## Drive

    node .agents/skills/verify-aletha/scripts/drive.mjs <feature>

Drives one feature end to end: copies its fixtures, runs the real CLI in each copy, prints every
command with its output and exit code, and asserts the expected exit code and output. Any
unexpected result exits 1 and names the case. `drive.mjs list` prints the features with a driver,
without importing them; it exits 1 when `drivers/` is missing, no folder, or holds no driver.

A new feature gets four things in the same PR, all agent paths (no human merge): a fixture under
`fixtures/<area>/`, a driver file `drivers/<feature>.mjs`, a feature-map file
`features/<feature>.md` (format in `features/README.md`) and its row there. Set `last_verified` to
the date of your drive run. `drive.mjs` itself is protected: a helper that several drivers share
goes there in a ticket of its own; one that only your driver uses stays in your driver.

**Driver contract.** `<feature>` matches `^[a-z0-9]+(-[a-z0-9]+)*$` and is not `doctor`,
`cleanup` or `list`. The file is a regular file (no symlink), imports its helpers from
`../scripts/drive.mjs` (list under Helpers) and exports:

- `fixtures`: the paths under `fixtures/` it reads, relative to `fixtures/` (no `..`); `doctor`
  checks that they exist;
- `default`: `drive()`, sync or async. It drives the feature through the helpers, which print the
  transcript, and throws `DriveFailure` naming the case when a case fails. Make temp dirs only
  with `makeTempDir`, `copyFixture` or `withFixtures`.

The runner owns the verdict: it refuses an invalid name and a missing or symlinked file before
importing anything, and a module without the contract before `drive()` runs (exit 1, naming the
cause). It prints `✖ <message>` and exits 1 when `drive()` throws, and prints
`drive <feature>: ok` and exits 0 only once `drive()` resolved. Until then the exit code is 1: a
driver that ends the process first, at import or in `drive()` (`process.exit`, a promise that
never settles), exits 1. Every temp dir `makeTempDir` made is removed whenever the process ends on
its own; a driver that keeps the process alive (an open timer or server) runs until it is killed,
and `cleanup` removes what a killed run left.

**What a driver can do.** A driver is PR code like a test file under `packages/`: it runs only
through `drive.mjs` in proof commands, locally (`evidence.mjs run|rerun`, also inside `ship`,
with GitHub tokens stripped) and in CI's `gate-exec` job (no token, read-only contents), never in
the `gate` job that decides the merge. It can run any code there and could print the `ok` line
itself or assert less than its claim; the reviewer checks that its cases match the feature map.

## Evidence

Capture the drive as the proof run for a ticket criterion:

    node tools/evidence.mjs run P3 "policy check accepts a valid and rejects an invalid policy" -- node .agents/skills/verify-aletha/scripts/drive.mjs policy-check

The transcript holds both the accepted and the rejected case. CI reruns the command from a clean
checkout, so it must not depend on anything outside the repo besides `pnpm install`.

## Cleanup

Every temp directory is created by `mkdtemp` under `os.tmpdir()` with the prefix `aletha-verify-`,
holds an owner marker `.aletha-verify-pid` with the PID of the process that created it, and is
removed in a `finally`, also when a case fails. Leftovers from a killed run (`--dry-run` only
lists what would go):

    node .agents/skills/verify-aletha/scripts/drive.mjs cleanup --dry-run
    node .agents/skills/verify-aletha/scripts/drive.mjs cleanup
    node packages/cli/src/bin.ts verify cleanup --skill <skill dir> --root <app dir>

`drive.mjs cleanup` removes an `aletha-verify-*` directory only when the PID in its marker no
longer runs, or when it has no valid marker and is older than one hour. Directories of a
concurrent run stay (a `with-copy.mjs` copy in use too: its marker holds the PID of the
`with-copy.mjs` process); so does a leftover whose PID the system has since given to an unrelated
process (remove that one by hand). It never removes a directory of an `aletha verify doctor|drive`
run, one holding the process record `.aletha-verify-processes.json`, nor the directory holding the
skill or session folder such a record names (the fixture copy of a killed drive): its count line
then ends with `kept <n> of aletha verify runs; run aletha verify cleanup`, which stops the
processes and closes the browser session such a killed run left, then removes its directories; a
second `drive.mjs cleanup` then removes the copies. Either command may run first. Only real
directories directly in `os.tmpdir()` are candidates; a symlink is never followed, and the output
directories under `.aletha/.cache/drive/` are never touched. The rule is in
`features/drive-cleanup.md`. Check that nothing is left once no other run is active:

    test -z "$(find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'aletha-verify-*')"

## Helpers

`scripts/with-copy.mjs [--git] -- <command…>` runs a proof command in a scratch copy of this repo,
for proofs that write files or need a branch of their own. Use it instead of a hand-built `mktemp`
copy:

    node tools/evidence.mjs run P2 "agents-md rejects a missing AGENTS.md" --expect-exit 1 --expect-output 'AGENTS.md is missing' -- node .agents/skills/verify-aletha/scripts/with-copy.mjs -- 'rm AGENTS.md && pnpm gate --only agents-md'

- The copy holds every file of `git ls-files -co --exclude-standard` as it is in the working tree
  (uncommitted changes included, no `.git`) and the owner marker. Its `node_modules` are its own:
  `pnpm install --frozen-lockfile --offline --ignore-scripts` from the store this repo installed
  from, each package a clone or a copy, never a hard link or a link into this repo. Imports of
  workspace packages such as `@aletha/core` resolve to the copy's sources, and any `pnpm` command
  in the copy, `pnpm install` included, writes into the copy, never into this repo's install. It
  does reach pnpm's own state: the store and cache (a `pnpm add` there fetches into the store),
  a `<store>/projects/` link that dangles once the copy is gone, and a line in the cache's
  `lockfile-verified.jsonl`. When the offline install fails, the helper exits 125 and names the
  repair. The store or cache lacks a package (for example after `pnpm store prune`):
  `pnpm install --frozen-lockfile --force --config.optimistic-repeat-install=false` in this repo (a
  plain `pnpm install` reports "Already up to date" and refetches nothing; `--force` also installs
  optional dependencies of every platform). A manifest is ahead of `pnpm-lock.yaml`: `pnpm install`.
- The command runs there with `bash -c`, without `GITHUB_HEAD_REF`, `GITHUB_ACTIONS`,
  `ALETHA_EVIDENCE_RUN` and inherited `GIT_*` variables, so it behaves the same locally and in
  CI's evidence re-run. `pnpm_config_store_dir` names the store the copy was installed from, and
  pnpm's install-before-run is off, so a proof that edits a manifest does not start an online
  install. One argument after `--` is the script as written; several are quoted and joined, as in
  `evidence.mjs run`.
- Never run code in a copy you built by hand with links to this repo's `node_modules`: pnpm keys
  its install state by absolute path, so any `pnpm` command there installs first and writes through
  the links, re-pointing `@aletha/core` into the copy (#102). `drive.mjs doctor` detects that.
- Its exit code is the command's; a usage or setup error exits 125 with a message on stderr. The
  copy is removed afterwards, also when the command fails; a failed removal is reported on stderr
  and left to `cleanup`.
- `--git` makes the copy a repository: one commit, `refs/remotes/origin/main` at it, branch
  `<branchPrefix>999-probe` checked out, with `branchPrefix` from the copied `.aletha/policy.json`
  (`agent/999-probe` here), so ticket tools in the copy work on issue 999. A policy it cannot read
  is a setup error (exit 125). `node_modules` dirs and marker are in `.git/info/exclude`; the tree
  is clean. To prove behaviour under another prefix, edit the policy in a `--git` copy and switch
  branches there, or call `with-copy.mjs --git` again from inside it.
- A plain copy is no git repository: gate rows that read git (`repo-files`, `secrets`,
  `actions-pinned`, `map-drift`, `ratchet`) fail there by design. Run a whole gate, or any row or
  test that reads git, in a `--git` copy, and read a red result in a plain copy as that, not as a
  regression (#441).

`scripts/drive.mjs` is dependency-free ESM (Node builtins only) and exports for drivers:

- `DriveFailure`: the error a driver throws for a failed case.
- `ROOT`, `FIXTURES`, `BIN`: this repo, its `fixtures/` folder, the CLI entry `bin.ts`.
- `OWNER_MARKER`: the owner-marker file name in every temp dir, to exclude it from a temp repo.
- `ENV`: the environment for git and the CLI: no inherited `GIT_*`, `GITHUB_ACTIONS`,
  `GITHUB_HEAD_REF`; a fixed git identity.
- `makeTempDir()`: creates a fresh `aletha-verify-*` temp dir with the owner marker.
- `copyFixture(name)`: copies `fixtures/<name>/` into `makeTempDir()` and returns its path.
- `withFixtures(names, callback)`: calls `callback(...dirs)` with temp copies, removes them after.
- `aletha(args, cwd)`: runs the CLI from sources in `cwd`, returns `{ code, out }`.
- `node(args, cwd)`: runs `node <args>` in `cwd` with `ENV`, returns `{ code, stdout, stderr }`.
- `git(args, cwd)`: runs git in `cwd` with a fixed identity and without inherited `GIT_*`
  variables; throws on a non-zero exit.
- `gitAt(args, cwd, date)`: like `git` with author and committer date `date`; returns stdout.
- `initRepo(dir, excluded)`: makes `dir` an empty repo on `main` with auto-maintenance off and the
  root-anchored `excluded` paths in `.git/info/exclude`.
- `initGitRepo(dir)`: commits everything in `dir` but the marker on `main`, then checks out branch
  `feature`.
- `commitChange(dir, paths)`: appends a line to each path and commits.
- `commitAt(dir, message, date, files)`: writes `files` and commits them at `date`; returns the SHA.
- `expectRun({ label, args, cwd, exit, includes })`: runs, prints the transcript, and fails the
  drive unless the exit code matches and the output contains every `includes` string.
- `expectExact({ label, args, cwd, exit, out })`: like `expectRun`, but the whole output must
  equal `out`.

Subcommands: `doctor`, `cleanup [--dry-run]`, `list`, and one per driver file.
`scripts/doctor.test.mjs` tests `doctor`, driver discovery and the runner's verdict on scratch
layouts, `scripts/drive.test.mjs` the deletion rule of `cleanup`; both run in the gate's `test`
check: `pnpm exec vitest run --config vitest.config.ts .agents/skills/verify-aletha/scripts`.
