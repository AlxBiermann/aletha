## Summary

One class of file needed a human but had no owner in CODEOWNERS: a case variant of a protected name inside `agentPaths`, for example `packages/x/Scripts/a.mjs` or `docs/x/agents.md`. GitHub matches CODEOWNERS case-sensitively, so a bot approval would have satisfied code-owner review for it. The gate check `codeowners` and the product command `aletha gate codeowners --check` now refuse a tree that holds such a file, with the same line in both. `--check` also refuses a CODEOWNERS that is a symlink or a directory (the change of #139). This repository has no such file, so its gate stays green.

## Changes

- The gate check `codeowners` (Stage 0, `tools/gate/checks/codeowners.mjs`) fails when a path git would commit matches an `agentPaths` pattern, matches no `protectedPaths` pattern case-sensitively and matches one with case ignored. It prints one line per file, for example `packages/x/Scripts/a.mjs ← **/scripts/**: a case variant of a protected name inside agentPaths, unowned in CODEOWNERS; rename it to the pattern's case or move it out of agentPaths`.
- `aletha gate codeowners --check .github/CODEOWNERS` applies the same rule to the files `git ls-files -co --exclude-standard -z` lists in the working directory (sorted, each once, with a hook's `GIT_DIR` and the other repository variables removed), after the file comparison passed, and prints the same lines on stderr with exit 1. `fixtures/codeowners/unowned.json` holds the cases both implementations pass.
- Behaviour change: `--check` now needs a git work tree and its top level as working directory. Without a work tree it exits 1 with `codeowners: cannot list the tree's files (fatal: not a git repository (or any of the parent directories): .git); run it in the repository`; in a subdirectory with `codeowners: --check lists a work tree from its top level; the working directory is docs/ below it`. Printing the rendering without `--check` needs no git. The built-in gate check `aletha/codeowners` runs this command, so it is red in a judged tree that is no git work tree.
- `--check` accepts only a regular file: a symlink or a directory exits 1 with `codeowners: .github/CODEOWNERS must be a regular file, not a symlink or directory`.
- Which case folding: first the matcher of `gate protected-paths` itself (a regular expression's `i` flag, which never equates a non-ASCII character with an ASCII letter), so every file that verdict sends to a human for a protected pattern and that CODEOWNERS leaves unowned is refused. When that finds no pattern, the name is tried again with twelve characters written as their letters: the long s, the Kelvin sign, both sharp s, the dotless i and the ligatures U+FB00 to U+FB06. They are all non-ASCII characters that a Unicode case mapping turns into ASCII letters only (a test enumerates every code point). Measured on this machine over every code point: APFS opens an ASCII name for exactly these without the dotless i, for example `tsconfig.json` for `tſconfig.json` and `tsconﬁg.json`.
- A variant outside `agentPaths` (`Tools/x.mjs`, `.GitHub/workflows/x.yml`) is owned by the `*` line of CODEOWNERS and stays accepted; tests in all three places hold that.
- On macOS (`core.ignorecase=true`) a write to `packages/y/Scripts/b.mjs` next to an existing `packages/y/scripts/` lands in that directory and git lists `packages/y/scripts/b.mjs`: no variant arises. A directory that exists only as `Scripts` is listed as typed and is refused. The check judges the names git lists; one test asserts the verdict for either kind of file system.
- Docs, the `gate-codeowners` driver (it now makes its copy a git repository and drives a variant, a symlink and a directory) and the feature maps `gate-codeowners`, `gate-protected-paths` and `gate-run` describe the rule.

## After merge

none

## Risks and deviations

- The hole before the change, reproduced on `main` at `57b6384` in a `with-copy.mjs --git` copy with `packages/x/Scripts/a.mjs` and `docs/x/agents.md` added: `pnpm gate --only codeowners,repo-files` printed `✔ repo-files`, `✔ codeowners`, `gate: GREEN` (exit 0); `node packages/cli/src/bin.ts gate codeowners --check .github/CODEOWNERS` printed `codeowners ok: .github/CODEOWNERS` (exit 0); `node tools/gate/checks/protected-paths.mjs --files-from` on the two names printed `packages/x/Scripts/a.mjs ← **/scripts/**` and `docs/x/agents.md ← **/AGENTS.md` (exit 1). The same two commands are now proofs P1 and P2 with exit 1.
- The product's rule reaches this repository's gate only after a promote of `tools/vendor/aletha.mjs` and #396 (the row `codeowners` then uses the built-in `aletha/codeowners`). Until then Stage 0's check alone enforces it here; both are pinned to the same fixture.
- Scope grew by three files before `start`: `packages/cli/src/gate/run-builtin.test.ts`, the `gate-run` driver and the `gate-run` map. Their scratch trees for `aletha/codeowners` were plain directories and are git repositories now.
- Beyond the ticket text: the twelve characters above are folded, and `--check` refuses a working directory below the top level. The ticket's three conditions are otherwise unchanged.
- Not changed, seen while measuring: `humanMergeFiles` itself (`gate protected-paths`, the `protected-paths` job) does not treat `packages/x/tſconfig.json` as protected, although APFS opens it as `tsconfig.json`. Inside `agentPaths` the new rule refuses such a file; outside them the `*` line owns it. A policy without `agentPaths` gets neither.
- A protected pattern that itself holds non-ASCII letters is matched as `gate protected-paths` matches it: no Unicode normalisation. This repository's patterns are ASCII. File systems other than APFS were not measured.
- CODEOWNERS is read with the policy matcher's semantics; that GitHub's matcher leaves exactly these paths unowned is inferred from its documentation, not measured against the live ruleset.
- A file name that is not valid UTF-8: Stage 0 refuses it (the message of `committablePaths`), the product judges the name as decoded.

## Untested until merge

- The check on Linux, where `Scripts/` can exist next to `scripts/` in one tree: one test takes that branch only on a case-sensitive file system. No Actions run before 2026-12-01.
- GitHub's own treatment of a case variant under the live ruleset.
