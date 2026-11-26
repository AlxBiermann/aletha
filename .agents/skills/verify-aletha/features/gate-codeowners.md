---
covers:
  - "packages/core/src/codeowners*"
  - "packages/core/src/policy.*"
  - "packages/cli/src/policy/**"
  - "packages/cli/src/gate/codeowners*"
  - "packages/cli/src/gate/agent-paths-cases.test.ts"
  - "packages/cli/src/gate/index.ts"
last_verified: 2026-11-25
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
- `fixtures/codeowners/` pins the exact text Stage 0 produces too: `policy.json` and its expected
  `CODEOWNERS`, and `refused.json` with the refusals and their exact issue lines. Since #128 the
  Stage 0 renderer `tools/gate/checks/codeowners.mjs` renders this repo's `.github/CODEOWNERS`
  (`--write`), and the gate check `codeowners` requires the committed file to equal it; the product
  tests compare both renderers on this repo's policy, so `--check .github/CODEOWNERS` passes
  wherever the gate does.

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
`--check CODEOWNERS` without `--policy` exits 0 with `codeowners ok: CODEOWNERS`; a copy with an
appended `/docs/ @someone` line exits 1 naming the line past the rendering's end and the `fix:`
command; a copy whose `/tools/**` line lost its owner exits 1 showing both versions of that line.
It writes three policies into the copy: one without both code-owner keys exits 1 (`codeOwner and
agentPaths are required`), one with `codeOwner` only exits 1 as an invalid policy naming
`agentPaths`, and one with an `agentPaths` pattern holding a space exits 1 naming its index.

## Gotchas

- `packages/cli/src/gate/index.ts` exports only what another module imports: an unread
  re-export is red in `gate:dead-code` (#114 removed `GateRunOptions`).
- `aletha gate workflow` (#466) and `aletha gate publish` (#467) are registered in the same
  `packages/cli/src/gate/index.ts` through `addWorkflowCommand` and `addPublishCommand`; they
  read no policy and change nothing here (feature maps `gate-workflow`, `gate-publish`).
- CODEOWNERS paths are case sensitive and the policy's `protectedPaths` matching is not: a case
  variant of a protected file inside the allowlist (`packages/cli/TSCONFIG.json` under
  `packages/**`) is unowned in the rendered file while `aletha gate protected-paths` still asks
  for a human. The `protected-paths` verdict is the stricter of the two.
- CODEOWNERS follows gitignore rules, under which `/README.md` would also cover a directory of that
  name and everything below it, while the policy matcher matches only the file (not verified on
  GitHub). Agent paths written as directory globs (`docs/**`) or exact files avoid the difference.
- The whole policy is validated before rendering: an `identity.agent` other than `shared` or `app`
  (#125), a `tracker.adapter` other than `github-labels` or `github-project` (#127), an
  `overrides` entry without `until` (#356) or auto-merge switched on without `autoMerge.override`
  (#463; with auto-merge off the key is optional) is `policy invalid` here too, although the
  rendering never reads those keys.
- The rendering does not depend on `--policy`: the header always names `.aletha/policy.json`, so
  Stage 0 and the CLI produce the same bytes for the same policy.
