## Summary

Stage 0's gate runner `tools/gate/run.mjs` is deleted together with its tests. Since #403 its registry was empty and no row of `.aletha/gate.json` called it. `tools/gate/gate-json.test.mjs` no longer compares the config with the runner's `CHECKS`. It pins every row whole and in its place, and holds each row to the form that keeps judging safe: a `run` row runs code the judge has, written `"$ALETHA_GATE_JUDGE/…"` with `--root "$ALETHA_GATE_ROOT"`, or a `node_modules/.bin` tool with its `--config`, and every row has a `phase` or is a built-in. For a user of the repo nothing changes: `pnpm gate`, pre-push, the stop hooks and CI already ran the product.

## Changes

- `tools/gate/run.mjs`, `run.test.mjs` and `run-report.test.mjs` are deleted, along with the runner's entry in `dead-code.json` and in `.aletha/baseline.json`.
- `tools/gate/gate-json.test.mjs` pins every row (`PINNED`) and adds the form check, with rejecting cases:
  - a row that runs `tools/` relative to its working directory;
  - a `run` row without `phase`;
  - the judge's script without `--root`;
  - judge code that does not exist, or that leaves the judge (`$ALETHA_GATE_JUDGE/../pr/…`);
  - a tool that searches its own config;
  - a second command chained, substituted or redirected behind a form that passes (`; …`, `&& …`, `$(…)`, `> …`, `|| …`); every word of a row's command must be plain;
  - a row the test does not pin.
- `packages/cli/src/gate/run.test.ts`: the Stage 0 parity block becomes "the report layout". The same cases now check the product's reports against fixed text that I computed once from the old runner, so the 40-line cap, the ANSI and CRLF stripping, `(no output)`, the budget and `--durations` lines stay pinned.
- These tests no longer name the runner: `proof-command.test.mjs`, `agents-md.test.mjs`, `repo-files.test.mjs`, `workflow-judge.test.mjs` and `repo-signals.test.ts`. Comments in `packages/core/src/gate-config.ts`, `packages/cli/src/gate/run-report.ts` and `tools/lib/proof-command.mjs` call it "former" now.
- The docs (`principles.md`, `this-repo.md`, `gate.md`, `self-hosting.md`, `one-command.md`, `gate-runner.md`, `base-judges-pr.md`, `gate-exec-time.md`, `repo-contracts.md`) and the feature maps `gate-run` and `level` describe Stage 0 without a runner, and name it only in the past tense. Both maps were driven green.

## After merge

none

## Risks and deviations

- **The scope grew beyond the ticket text.** P2 stays red as long as any test names the runner's path. So `run-report.test.mjs` (deleted), `dead-code.json`, three more tests that used the path as an example, the `level` map that covers one of them, and the docs that described the runner as current joined the Scope.
- **One test case got simpler.** `agents-md.test.mjs` planted a `tools/gate/run.mjs` in the judged tree to show its `CHECKS` were ignored. The file no longer exists anywhere, so the case now checks only that an undeclared `gate:<id>` is refused.
- **`ROW_KEYS` is gone.** Every row is now pinned whole, so a key outside a pinned row is reported against that row, and an unpinned row is refused outright.
- **Historical docs stay as they are.** `actions-out-of-minutes.md`, `level-signals.md` and `promote.md` mention the runner only in the past tense or in a measurement at a fixed commit, so I left them unchanged.
- **The vendored bundle still has the old comments.** `tools/vendor/aletha.mjs` keeps the old wording of the changed comments until the next promote. `pnpm promote --check` reports that, but no gate runs it.
- **One comment stays as it was.** The `aletha/evidence` entry in `packages/core/src/gate-config.ts:144` still reads "Stage 0's `evidence` check". It sits inside the `BUILTINS` table, which `tools/lib/bundle-callers.test.mjs` pins by sha256 as a guard that no built-in runs `verify`. Rewording it turned that test red in the pre-push suite, and a comment is no reason to re-pin a security guard.

## Untested until merge

CI judges this pull request with `main`'s gate config and checks. Its rows do not call the runner (since #403), so the result is the same; P1–P4 prove the branch locally.
