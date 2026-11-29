## Summary

Ticket #450 asked for a guard that keeps the former name Trellis from coming back after the rename to Aletha. A new test, `tools/former-name.test.mjs`, reads every tracked path and text file and fails on each case-insensitive `trellis` that its allow-list does not cover, naming the file, the line and the new form. It runs in the existing test suite, so no gate check and no config change is added. Because the test lives under `tools/`, you merge this PR.

## Changes

- New test `tools/former-name.test.mjs`: a tracked file or path with the old name fails the test with `<file>:<line>: <old word> → <new word>` and the fix (rename, or add an allow-list entry with a reason).
- The allow-list sits in the test; each entry is a path or glob, the literal text that may stay (or none: any mention in that file) and a reason: the App login `trellis-ai-workflow-agent` in the 13 files that name it, the two-line note in `AGENTS.md`, the former evidence root `.trellis/evidence/` in `packages/core/src/evidence.ts` and the tests and docs that describe it, the old omp hook name in `packages/core/src/repo-signals.test.ts`, the evidence records under `.aletha/evidence/**`, and the test itself.
- An allow-list entry that matches no tracked file or covers no mention fails the test, so the list cannot rot (for example once the App is renamed).
- Binary files are skipped with `isBinary` of `tools/lib/change-key.mjs`; a symlink is read as its target; untracked files are not read.
- In a tree without git the repository scan is skipped and prints `former-name: no git checkout at the repository root; skipping the tracked-files scan`; the refusal tests build their own temp git repos and still run.

## After merge

none

## Risks and deviations

- Leftovers found on `main`: none. Every remaining mention is one the rename kept on purpose (listed above).
- `tools/vendor/aletha.mjs` holds the former evidence root too, but it has no allow-list entry: it contains a literal U+FFFD (inside `isBinary` itself), so the repository's binary rule reads it as binary and the scan skips it. The former name could therefore come back in the bundle unseen; its source under `packages/` is scanned, so only a name from a bundled dependency or the bundler would slip through. The rename PR's check had listed the bundle.
- P5 was reworded after `start` (shipped with `--criteria-changed`): vitest counts the tests a `-t` filter leaves out as skipped, so `Tests +1 skipped` could not appear, and its default reporter hides a passing file's console output. The proof runs the whole file with `--reporter=verbose` in the copy without git and expects the skip line and `Tests +5 passed | 1 skipped`.
- P6 is captured as `pnpm gate --phase static`, the form the evidence tool requires.

## Untested until merge

- The scan on the Linux runner (`gate-exec`): run here on macOS only, once with a scrubbed environment (`CI=true env -u GH_TOKEN -u GITHUB_TOKEN`).
