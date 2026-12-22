---
covers:
  - "packages/core/src/codeowners*"
  - "packages/core/src/policy.*"
  - "packages/cli/src/policy/**"
  - "packages/cli/src/gate/codeowners*"
  - "packages/cli/src/gate/agent-paths-cases.test.ts"
  - "packages/cli/src/gate/index.ts"
last_verified: 2026-12-22
status: verified
---

# gate codeowners

## Sub-features

- Renders the `CODEOWNERS` file that the code-owner keys of `.aletha/policy.json` in the working
  directory (or of `--policy <path>`) imply, and prints it to stdout with exit 0. The file fails
  closed: three header comment lines (generated from `.aletha/policy.json`, the regeneration
  command `aletha gate codeowners > .github/CODEOWNERS`, the rule that the last match wins), then
  `* @<codeOwner>` (everything is owned), one line per `agentPaths` pattern without an owner (the
  allowlist is unowned), and one line per `protectedPaths` pattern with `@<codeOwner>` (protected
  paths inside the allowlist are owned again).
- Translates each policy glob: a pattern starting with `**/` is kept, any other gets a leading `/`,
  so it is anchored at the root as the policy matcher is (`tools/**` becomes `/tools/**`, `**.txt`
  becomes `/**.txt`).
- Refuses a pattern CODEOWNERS cannot express as the policy means it (whitespace, a control
  character, `#`, `\`, or a trailing `/`, which CODEOWNERS reads as a whole directory): prints
  `codeowners: cannot render <path>` and one line per pattern with its key path and index
  (`agentPaths.5: CODEOWNERS cannot express …`), the pattern JSON-quoted (`\t`, `\n` and the other
  short escapes stay) with every character still outside printable ASCII as `\uXXXX`, exit 1.
- Refuses a policy without `codeOwner` and `agentPaths` with a `(root)` line naming both, exit 1.
  One of the two keys alone is an invalid policy: `policy invalid: <path>` with
  `agentPaths: required with codeOwner` (or the reverse), exit 1.
- `--check <file>`: compares the file with the rendering. Equal: `codeowners ok: <file>`, exit 0.
  Different: on stderr `codeowners: <file> differs from the rendering of <policy> at line <n>`,
  the expected and the found line JSON-quoted (`(end of file)` past the last line), and a `fix:`
  line with the command that regenerates the file; exit 1. An unreadable file: `codeowners:` and
  the read error, exit 1.
- `--check` accepts only a regular file (#139, folded into #141): a symlink or a directory at
  `<file>` exits 1 with `codeowners: <file> must be a regular file, not a symlink or directory`
  (`lstat`, as Stage 0's check did). GitHub reads a symlink's blob, which is its target path, not
  the file it points to.
- `--check` refuses a tree with a case variant of a protected name inside `agentPaths` (#141).
  After the comparison passed it lists the files of the working directory with
  `git ls-files -co --exclude-standard -z` (tracked and untracked, not ignored) and prints on
  stderr, for each file that an `agentPaths` pattern matches (case sensitive), that no
  `protectedPaths` pattern matches case-sensitively and that one matches with case ignored:
  `<file> ← <pattern>: a case variant of a protected name inside agentPaths, unowned in CODEOWNERS; rename it to the pattern's case or move it out of agentPaths`,
  exit 1; the file name is printed as `gate protected-paths` prints it and the pattern is the
  first that matches with case ignored. Such a file needs a human by `gate protected-paths` but
  no CODEOWNERS line owns it. Case is ignored as `gate protected-paths` ignores it (a regular
  expression's `i` flag) and, when that finds no pattern, after writing as their letters the
  twelve non-ASCII characters that a Unicode case mapping turns into ASCII letters only: `ſ`
  (U+017F) as `s`, the Kelvin sign (U+212A) as `k`, `ß` and `ẞ` as `ss`, the dotless `ı` as `i`
  and the ligatures U+FB00 to U+FB06 (`ﬁ` as `fi`, `ﬆ` as `st`). APFS opens `tsconfig.json` for
  `tſconfig.json` and for `tsconﬁg.json` (measured over all code points: these characters without
  `ı`). A variant outside `agentPaths` (`Tools/x.mjs`) is owned by `*` and accepted. The names
  are listed sorted, each once, with git's repository variables (`GIT_DIR`, `GIT_WORK_TREE` and
  the like) removed and `LC_ALL=C`. Without a git work tree it exits 1 with
  `codeowners: cannot list the tree's files (<git's first line>); run it in the repository`;
  below a work tree's top level, where git lists names the policy's patterns do not match, with
  `codeowners: --check lists a work tree from its top level; the working directory is <path> below it`.
  Printing the rendering (no `--check`) lists nothing and needs no git.
- `fixtures/codeowners/unowned.json` holds the shared cases of that rule: a policy, path lists
  and the expected lines; this command (over a git index built from the lists) prints them. Stage
  0's `unownedProtectedLines` printed the same until #593 removed Stage 0's check.
- `fixtures/codeowners/` pins the exact text Stage 0's renderer produces too: `policy.json` and
  its expected `CODEOWNERS`, and `refused.json` with the refusals and their exact issue lines.
  Since #128 `node tools/gate/checks/codeowners.mjs --write` renders this repo's
  `.github/CODEOWNERS`, and the product tests compare both renderers on this repo's policy. Since
  #593 this repo's gate row `codeowners` is this command's built-in `aletha/codeowners`
  (`--check .github/CODEOWNERS` in the judged tree, with the row's own fix naming `--write`).

## How to get to it (user POV)

From the root of a repo whose policy has `codeOwner` and `agentPaths`, run
`aletha gate codeowners > .github/CODEOWNERS` to write the file and
`aletha gate codeowners --check .github/CODEOWNERS` to verify it is current. During development
the command is `node packages/cli/src/bin.ts gate codeowners`. A user sees the file text, the line
`codeowners ok`, or the first differing line with the command that fixes it.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs gate-codeowners`. It copies
`fixtures/codeowners/` into an `aletha-verify-*` temp directory and asserts: `--policy policy.json`
prints the fixture `CODEOWNERS`; with the policy copied to `.aletha/policy.json`,
`--check CODEOWNERS` without `--policy` exits 1 while the copy is no git work tree (`cannot list
the tree's files`), and after `git init` exits 0 with `codeowners ok: CODEOWNERS`; with
`packages/x/Scripts/a.mjs`, `packages/x/TSCONFIG.json` and `Tools/x.mjs` written it exits 1 with
one `a case variant of a protected name` line for each of the first two and none for `Tools/`;
with `packages/` removed, a symlink `link` to `CODEOWNERS` and the directory `Tools` each exit 1
with `must be a regular file, not a symlink or directory`, and `--check CODEOWNERS` exits 0 again;
a copy with an appended `/docs/ @someone` line exits 1 naming the line past the rendering's end
and the `fix:` command; a copy whose `/tools/**` line lost its owner exits 1 showing both versions
of that line. It writes three policies into the copy: one without both code-owner keys exits 1
(`codeOwner and agentPaths are required`), one with `codeOwner` only exits 1 as an invalid policy
naming `agentPaths`, and one with an `agentPaths` pattern holding a space exits 1 naming its
index.

## Gotchas

- `parsePolicy` checks the optional `usage` (#635: where the stop hook records token usage) and
  `decisionModel` (#1073: advisory provider) keys. Neither changes the rendered file.
- `packages/cli/src/gate/index.ts` exports only what another module imports: an unread
  re-export is red in `gate:dead-code` (#114 removed `GateRunOptions`).
- `aletha gate workflow` (#466) and `aletha gate publish` (#467) are registered in the same
  `packages/cli/src/gate/index.ts` through `addWorkflowCommand` and `addPublishCommand`; they
  read no policy and change nothing here (feature maps `gate-workflow`, `gate-publish`).
- CODEOWNERS paths are case sensitive and the policy's `protectedPaths` matching is not: a case
  variant of a protected file inside the allowlist (`packages/cli/TSCONFIG.json` under
  `packages/**`) is unowned in the rendered file while `aletha gate protected-paths` still asks
  for a human. No rendering can list every casing, so `--check` refuses the file instead (#141).
- On a case-insensitive file system (macOS, `core.ignorecase=true`) a write to
  `packages/x/Scripts/b.mjs` next to an existing `packages/x/scripts/` lands in that directory and
  git lists `packages/x/scripts/b.mjs`, which its protected line owns: no hit. The variant can
  exist there only as a directory or file of its own, and on Linux (GitHub) next to the
  lower-case one. `--check` judges the names git lists.
- `gate protected-paths` itself does not fold those twelve characters: `packages/x/tſconfig.json`
  needs no human by its verdict. Inside `agentPaths` `--check` refuses the file; outside them the
  `*` line owns it; a policy without `agentPaths` has neither.
- CODEOWNERS follows gitignore rules, under which `/README.md` would also cover a directory of that
  name and everything below it, while the policy matcher matches only the file (not verified on
  GitHub). Agent paths written as directory globs (`docs/**`) or exact files avoid the difference.
- The whole policy is validated before rendering: an `identity.agent` other than `shared` or `app`
  (#125), a `tracker.adapter` other than `github-labels` or `github-project` (#127), an
  `overrides` entry without `until` (#356) or auto-merge switched on without `autoMerge.override`
  (#463; with auto-merge off, or beside a level of 3 or 4 (#1216), the key is optional) is `policy invalid` here too, although the
  rendering never reads those keys.
- The rendering does not depend on `--policy`: the header always names `.aletha/policy.json`, so
  Stage 0 and the CLI produce the same bytes for the same policy.
- #1231 registered `aletha gate boundaries` beside it (map `depcruise-electron-preset.md`).
