---
covers:
  - "packages/core/src/policy*"
  - "packages/cli/src/policy/**"
  - "packages/cli/src/gate/**"
last_verified: 2026-11-18
status: verified
---

# gate protected-paths

## Sub-features

- Reads a list of repo-relative paths, one per line, from `--files-from <file>`; each line is
  trimmed and blank lines are skipped.
- Matches each path against `protectedPaths` of `.trellis/policy.json` in the working directory, or
  of the file given with `--policy <path>`: `**` as a whole segment spans directories (dot-directories
  too), `*` and `?` stay within one segment, every wildcard matches line terminators (`\r`, U+2028,
  U+2029) inside a name, case is ignored.
- Protected files: prints `protected paths touched; this change needs a human merge:`, then one line
  `<file> ← <pattern>` per protected file with its first matching pattern, and exits 1.
- No protected file: prints `no protected paths touched (<n> files checked)` and exits 0.
- Invalid policy (missing `protectedPaths`, unsupported glob syntax, unreadable file): prints
  `policy invalid: <path>` and one indented line per problem starting with the key path, exits 1.
- Missing `--files-from`: commander's error on stderr, exit 1. Unreadable list:
  `protected-paths: <error>` on stderr, exit 1.
- Same verdict and output as the Stage 0 check `tools/gate/checks/protected-paths.mjs` that CI's
  `protected-paths` job runs, given the same policy (Stage 0 has no `--policy` option).

## How to get to it (user POV)

List the files a change touches and pass the list, from the root of the repo whose policy applies:
`git diff --name-only --no-renames -z origin/main...HEAD | tr '\0' '\n' > files.txt`, then
`trellis gate protected-paths --files-from files.txt`.
During development the command is `node packages/cli/src/bin.ts gate protected-paths`. A user sees
either the single `no protected paths touched` line or the header followed by each protected file
and the pattern that protects it.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs gate-protected-paths`. It copies
`fixtures/protected-paths/repo/` (a policy protecting `.github/**`, `tools/**` and
`**/tsconfig*.json`, file lists under `lists/`, broken policies under `policies/`) into a
`trellis-verify-*` temp directory and asserts: `lists/hits.txt` exits 1 and names three files with
their patterns (one under a dot-directory, one in other case); `lists/clean.txt` exits 0 with
`2 files checked`; a policy without `protectedPaths` and one with `!` in a pattern exit 1 naming the
key path; a missing `--files-from` exits 1. Then it runs Stage 0's
`tools/gate/checks/protected-paths.mjs` and the CLI with a copy of this repo's policy on both lists
and on a list file that does not exist, and asserts identical exit code, stdout and stderr.

## Gotchas

- Stage 0 always reads this repo's own `.trellis/policy.json`, wherever it runs; the CLI reads the
  policy relative to the working directory. Compare them with the same policy, as the driver does.
- `.github/**` does not match `.github` itself, only paths below it, in both implementations.
- `--files-from /dev/stdin` works behind a shell pipe (`printf … | trellis …`), not when Node
  spawns the command with `input`: on Linux that stdin is a socket and the read fails with `ENXIO`
  (on macOS an empty `input` fails with `EACCES`). Tests write the list to a file; use `/dev/null`
  for an empty list.
- Error lines for an invalid policy come from zod; assert on the key path only.
- Build the list with `--no-renames -z`: plain `git diff --name-only` lists only the new path of a
  rename (moving a file out of `tools/` would pass) and C-quotes names with non-ASCII bytes, `"`,
  `\` or control characters (`"tools/\303\244.mjs"` matches no pattern); `core.quotePath=false`
  stops only the non-ASCII quoting. A name containing a newline still splits into two lines. A
  `\r`, U+2028 or U+2029 inside a name stays on its line and matches, but one at the start or end
  of a name is removed by the trim (as are spaces), so `secret\r` is judged as `secret`. Both
  holes go away with the verbatim NUL-separated list of #88.
- The policy is read from the working tree. On the branch being judged, a change that drops a
  pattern from `.trellis/policy.json` would be judged by its own weakened policy; judge a change
  with the base branch's policy: `git show origin/main:.trellis/policy.json > base-policy.json`,
  then `--policy base-policy.json` (CI's `protected-paths` job checks out the base branch for this
  reason).
