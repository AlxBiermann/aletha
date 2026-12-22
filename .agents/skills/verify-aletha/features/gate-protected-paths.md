---
covers:
  - "packages/core/src/policy*"
  - "packages/cli/src/policy/**"
  - "packages/cli/src/gate/protected-paths*"
  - "packages/cli/src/gate/agent-paths-cases.test.ts"
  - "packages/cli/src/gate/index.ts"
last_verified: 2026-12-22
status: verified
---

# gate protected-paths

## Sub-features

- Reads a list of repo-relative paths from `--files-from <file>`: by default one per line, each
  line trimmed and blank lines skipped (for hand use), and a list holding a NUL byte is rejected
  (`protected-paths: the list holds a NUL byte; pass -z …`, exit 1) instead of being read as one
  name; with `-z` NUL-separated, each name taken verbatim (no trimming, a newline stays in the
  name), only an empty last record dropped.
- Matches each path against `protectedPaths` of `.aletha/policy.json` in the working directory, or
  of the file given with `--policy <path>`: `**` as a whole segment spans directories (dot-directories
  too), `*` and `?` stay within one segment, every wildcard matches line terminators (`\r`, U+2028,
  U+2029) inside a name, case is ignored.
- With the code-owner keys in the policy (`codeOwner`, `agentPaths`), a path that matches no
  protected pattern also needs a human merge when it matches no `agentPaths` pattern, matched
  **case-sensitively** (as CODEOWNERS is): `Packages/a.ts`, `.gitignore` or a new top-level
  directory under an allowlist of `packages/**`. A protected pattern wins inside the allowlist
  (`packages/cli/tsconfig.json ← **/tsconfig*.json`). Without the keys only `protectedPaths` count.
- Protected files: prints `protected paths touched; this change needs a human merge:`, then one line
  `<file> ← <pattern>` per such file with its first matching protected pattern, or
  `<file> ← (outside agentPaths)`, in list order, and exits 1. A name that
  is empty, contains a control character (C0, DEL, C1, U+2028, U+2029) or `←`, starts with `"`,
  or starts or ends with whitespace is printed JSON-quoted (DEL, C1, U+2028 and U+2029 as `\uXXXX`),
  so every hit is one unambiguous line.
- Nothing needs a human: prints `no protected paths touched (<n> files checked)` and exits 0; `<n>`
  counts the paths read (records with `-z`, not lines).
- Invalid policy (missing `protectedPaths`, unsupported glob syntax, unreadable file): prints
  `policy invalid: <path>` and one indented line per problem starting with the key path, exits 1.
- Missing `--files-from`: commander's error on stderr, exit 1. Unreadable list:
  `protected-paths: <error>` on stderr, exit 1.
- Same verdict and output as the Stage 0 check `tools/gate/checks/protected-paths.mjs` (also with
  `-z`) that CI's `protected-paths` job runs, given the same policy, code-owner keys included:
  Stage 0 decides with the same rule since #128 (its `humanMergeFiles`; it has no `--policy`
  option and always reads this repo's policy, which now has `agentPaths`).
  `fixtures/protected-paths/lists.json` pins the list parsing and the name display of both;
  `fixtures/protected-paths/agent-paths.json` the `agentPaths` verdicts.

## How to get to it (user POV)

List the files a change touches and pass the list, from the root of the repo whose policy applies:
`git diff --name-only --no-renames -z origin/main...HEAD > files.nul`, then
`aletha gate protected-paths --files-from files.nul -z`.
During development the command is `node packages/cli/src/bin.ts gate protected-paths`. A user sees
either the single `no protected paths touched` line or the header followed by each protected file
and the pattern that protects it.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs gate-protected-paths`. It copies
`fixtures/protected-paths/repo/` (a policy protecting `.github/**`, `tools/**` and
`**/tsconfig*.json`, file lists under `lists/`, broken policies under `policies/`) into a
`aletha-verify-*` temp directory and asserts: `lists/hits.txt` exits 1 and names three files with
their patterns (one under a dot-directory, one in other case); `lists/clean.txt` exits 0 with
`2 files checked`; a policy without `protectedPaths` and one with `!` in a pattern exit 1 naming the
key path; a missing `--files-from` exits 1. It writes two NUL-separated lists into the copy:
`lists/hits.nul` (`tools/x\r`, `.github/a\nb.yml`, and `README.md` with a leading and a trailing
space) exits 1 with both protected names JSON-quoted, and without `-z` exits 1 asking for `-z`;
`lists/clean.nul` (`README.md`, `docs/ x.md `, `docs/a\nb.md`, all inside this repo's
`agentPaths`) exits 0 with `3 files checked`. Then it runs Stage 0's
`tools/gate/checks/protected-paths.mjs` and the CLI with a copy of this repo's policy on the line
lists, the NUL lists (with `-z`), a list file that does not exist (with and without `-z`) and every
list in `fixtures/protected-paths/lists.json`, and asserts identical exit code, stdout and stderr.
Last, with `fixtures/protected-paths/agent-paths-policy.json` copied to `policies/agent-paths.json`,
a list of `Packages/a.ts`, `packages/core/src/a.ts`, `.gitignore` and `packages/cli/tsconfig.json`
exits 1 naming `Packages/a.ts` and `.gitignore` as outside `agentPaths` and the tsconfig with
`**/tsconfig*.json`, in list order, and a list of `packages/core/src/a.ts` alone exits 0 with
`1 files checked`.

## Gotchas

- `parsePolicy` checks the optional `usage` (#635: where the stop hook records token usage) and
  `decisionModel` (#1073: advisory provider) keys. Neither changes which paths are protected.
- `packages/cli/src/gate/index.ts` exports only what another module imports: an unread
  re-export is red in `gate:dead-code` (#114 removed `GateRunOptions`).
- `aletha gate workflow` (#466) and `aletha gate publish` (#467) are registered in the same
  `packages/cli/src/gate/index.ts` through `addWorkflowCommand` and `addPublishCommand`; they
  read no policy and change nothing here (feature maps `gate-workflow`, `gate-publish`).
- Stage 0 always reads this repo's own `.aletha/policy.json`, wherever it runs; the CLI reads the
  policy relative to the working directory. Compare them with the same policy, as the driver does.
- `.github/**` does not match `.github` itself, only paths below it, in both implementations.
- `--files-from /dev/stdin` works behind a shell pipe (`printf … | aletha …`), not when Node
  spawns the command with `input`: on Linux that stdin is a socket and the read fails with `ENXIO`
  (on macOS an empty `input` fails with `EACCES`). Tests write the list to a file; use `/dev/null`
  for an empty list.
- Error lines for an invalid policy come from zod; assert on the key path only. The whole policy is
  validated, so an `identity.agent` other than `shared` or `app` (#125), a `tracker.adapter`
  other than `github-labels` or `github-project` (#127), an `overrides` entry without `until`
  (#356) or auto-merge switched on without `autoMerge.override` (#463; with auto-merge off, or
  beside a level of 3 or 4 (#1216), the key is optional) refuses the check too. The unit tests' policy without `protectedPaths` is
  `fixtures/policy/invalid/.aletha/policy.json`, the one `policy check` and its driver use; there
  is no second copy under `packages/cli/` (#107).
- Build the list with `--no-renames -z` and pass `-z`: plain `git diff --name-only` lists only the
  new path of a rename (moving a file out of `tools/` would pass) and C-quotes names with non-ASCII
  bytes, `"`, `\` or control characters (`"tools/\303\244.mjs"` matches no pattern). Without `-z`
  a name containing a newline splits into two lines that match nothing, and the trim turns
  `secret\r` or ` tools/x` into another name.
- A list file name never contains the line terminators a listed name may hold: the driver and the
  tests build such lists as strings and write them to plainly named files.
- The policy is read from the working tree. On the branch being judged, a change that drops a
  pattern from `.aletha/policy.json` would be judged by its own weakened policy; judge a change
  with the base branch's policy: `git show origin/main:.aletha/policy.json > base-policy.json`,
  then `--policy base-policy.json` (CI's `protected-paths` job checks out the base branch for this
  reason).
- `agentPaths` matching is case sensitive but `protectedPaths` matching is not, so
  `packages/cli/TSCONFIG.json` is protected while `Packages/a.ts` is merely outside the allowlist;
  both need a human. CODEOWNERS (`aletha gate codeowners`) cannot ignore case, so a case variant
  of a protected file inside the allowlist is owned by nobody; this command still asks for a
  human, and since #141 `aletha gate codeowners --check` and `gate:codeowners` refuse a tree that
  holds such a file (`unownedProtectedFiles` in the same `policy-paths.ts`, feature map
  `gate-codeowners`).
- The matcher in `packages/core/src/policy-paths.ts` is shared: `matchingFiles` (case sensitive,
  as `agentPaths`) also decides which changed files a gate check's `files` globs select in
  `aletha gate run --changed` (`features/gate-run.md`). A change to the glob semantics changes
  both features; drive both.
- #1231 registered `aletha gate boundaries` beside it (map `depcruise-electron-preset.md`).
