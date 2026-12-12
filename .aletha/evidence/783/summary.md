## Summary

The ticket asked that this repo's ratchet hold vitest's test files to one size threshold, `max-lines` 600 non-blank, non-comment lines (your decision on #613), and that the test files already above it enter the baseline with their measured line counts. For an agent this means: a new test file above 600 lines in `packages/` or `tools/` turns the gate red, and one of the admitted long test files may only shrink from now on. No test file was shortened here, and consumers' `eslint.config.ratchet.mjs` from `aletha init` stays without a test-file limit.

## Changes

- `eslint.config.ratchet.js`: the test-file entry gets `"max-lines": ["error", { max: 600, skipBlankLines: true, skipComments: true }]` next to `...aletha.configs.test.rules`; no other threshold (a `describe` callback is a function). Its comments say so.
- `node tools/gate/checks/ratchet.mjs update` admitted what the config change adds, through the merge base's config run (`--admit-from`, #782): one `max-lines` count with its measured value in each of 20 test files of 250, the largest `packages/cli/src/gate/run.test.ts` (1,420 lines), `packages/cli/src/ratchet/ratchet.test.ts` (1,245) and `packages/cli/src/correct/correct.test.ts` (1,106). `max-lines` leaves the baseline's `cleared` list, since it has counts again (#969 had cleared it). No other count or value changed.
- This PR is the admission, and your merge of the protected `eslint.config.ratchet.js` is the approval, as with #380 and #769.
- The test of `tools/gate/checks/ratchet.test.mjs` that said test files get no thresholds now pins the 600 limit: 600 lines pass, 601 are red in both `.test.ts` and `.test.mjs`, a complex function in a test file stays unjudged, `tools/vendor/` stays unjudged.
- The header comment of `tools/gate/checks/ratchet.mjs`, `docs/architecture/ratchet.md` (first bullet and "The `test` preset") and the gate paragraph of the feature map `ratchet` say the same; the map was driven again and passes.

## After merge

none

## Risks and deviations

- The numbers differ from the ticket's, measured on `2bc4f325`: on today's `main` (`cc1461b4`) 20 test files of 250 are above 600 (ticket: 19 of 205). The 20th is `packages/cli/src/task/task.test.ts` (621 lines), which #978 grew past 600 (386 non-blank lines before it) after this PR first shipped; `packages/cli/src/init/setup/run.test.ts` grew on `main` from 958 to 984 lines (#981) and is admitted at 984; `packages/cli/src/gate/run.test.ts` is now 1,420 lines (ticket: 1,318) and `packages/cli/src/correct/correct.test.ts` 1,106 (ticket: 1,105). As the ticket says, what `update` measures is admitted.
- Why CI went red after GitHub's updates of the branch: `--admit-from` lets the branch's baseline rise above `main`'s, but the tree is still judged against the branch's own `.aletha/baseline.json`, which held neither a `max-lines` count for `task.test.ts` nor the value 984 for `init/setup/run.test.ts` until `update` ran on the merged tree. So every merge of `main` that pushes a test file over 600, or grows an admitted one, needs `ratchet.mjs update` on this branch before it can merge; this branch is updated to `cc1461b4`.
- Admitted instead of shortened, the ticket's default. Splitting the 20 files is follow-up work.

## Untested until merge

- The `gate` job on GitHub judging this PR with `main`'s `tools/` and bundle, where `ratchet.mjs` admits the config change by linting the tree a second time with the merge base's `eslint.config.ratchet.js` and passing that report as `--admit-from` (#782). This branch changes only the header comment of `ratchet.mjs` and its test under `tools/`, so the local runs used the same judge code as `main`.
