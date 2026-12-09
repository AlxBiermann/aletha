## Summary

The ticket asked that this repo's ratchet judge source files with `aletha/no-swallowed-catch`, the rule that reports a `catch` which swallows every error, and that the swallowed `catch` clauses already in the tree enter the baseline. The rule reached the promoted bundle `tools/vendor/eslint-plugin.mjs` through #734 (in `configs.node` at `error`), so `eslint.config.ratchet.js` only had to stop holding it off. For an agent this means: a new `catch` that swallows every error in `packages/` or `tools/` turns the gate red with the file, the line and the rule's fix; a `catch` that rethrows what it does not expect passes. No existing `catch` was rewritten here.

## Changes

- `eslint.config.ratchet.js` drops the line `"aletha/no-swallowed-catch": "off"` and its comment from the source-file entry, so the rule now comes from `...aletha.configs.node.rules`. The test-file entry is unchanged: test files get only the `test` preset, which does not contain this rule. The config names the rule nowhere else.
- `node tools/gate/checks/ratchet.mjs update` admitted the rule's existing violations into `.aletha/baseline.json`: 91 counts in 67 files (37 files in `packages/cli`, 14 in `packages/core`, 16 under `tools/`), none in a test file. No other rule's count changed.
- This PR is the admission, and your merge of the protected `eslint.config.ratchet.js` is the approval (#283), as with #380.
- `docs/architecture/ratchet.md` ("The `node` preset") and the feature map `eslint-node-preset` say the rule is on, with the admitted counts; the sentence that it is held off is gone. The map was driven again and passes.

## After merge

none

## Risks and deviations

- The counts differ from the ticket's: it measured 85 counts in 62 files on `2bc4f325`; `update` measured 91 counts in 67 files on today's `main` (`59994d2e`), since `main` gained swallowed `catch` clauses in between. As the ticket says, what `update` measures is admitted.
- Admitted instead of fixed, the ticket's default. Lowering these counts is follow-up work, partly under the protected `tools/` (#614 touches it).

## Untested until merge

- The `gate` job on GitHub judging this PR with `main`'s `tools/` and bundle, where `ratchet.mjs` admits the config change by linting the tree a second time with the merge base's `eslint.config.ratchet.js` and passing that report as `--admit-from` (#782). This branch changes nothing under `tools/`, so the local runs used the same judge code as `main`.
