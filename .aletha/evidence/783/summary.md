## Summary

The ticket asked that this repo's ratchet hold vitest's test files to one size threshold, `max-lines` 600 non-blank, non-comment lines (your decision on #613), and that the test files already above it enter the baseline with their measured line counts. For an agent this means: a new test file above 600 lines in `packages/` or `tools/` turns the gate red, and one of the admitted long test files may only shrink from now on. No test file was shortened here, and consumers' `eslint.config.ratchet.mjs` from `aletha init` stays without a test-file limit.

## Changes

- `eslint.config.ratchet.js`: the test-file entry gets `"max-lines": ["error", { max: 600, skipBlankLines: true, skipComments: true }]` next to `...aletha.configs.test.rules`; no other threshold (a `describe` callback is a function). Its comments say so.
- `node tools/gate/checks/ratchet.mjs update` admitted one `max-lines` count and its measured value for 20 of 253 test files. The largest are `packages/cli/src/gate/run.test.ts` (1,420 lines), `packages/cli/src/ratchet/ratchet.test.ts` (1,245) and `packages/cli/src/init/setup/run.test.ts` (1,179). `max-lines` leaves `cleared` because it has counts again. All other counts and values match `main`, including its latest reductions.
- This PR is the admission, and your merge of the protected `eslint.config.ratchet.js` is the approval, as with #380 and #769.
- The test of `tools/gate/checks/ratchet.test.mjs` that said test files get no thresholds now pins the 600 limit: 600 lines pass, 601 are red in both `.test.ts` and `.test.mjs`, a complex function in a test file stays unjudged, `tools/vendor/` stays unjudged.
- The header comment of `tools/gate/checks/ratchet.mjs`, `docs/architecture/ratchet.md` (first bullet and "The `test` preset") and the gate paragraph of the feature map `ratchet` say the same; the map was driven again and passes.

## After merge

none

## Risks and deviations

- The ticket measured 19 of 205 test files above 600 on `2bc4f325`. On `ccdb9d2d`, `packages/cli/src/task/task.test.ts` is also above 600. Since the previous review, three measurements changed under `packages/cli/src/`: `task/task.test.ts` from 621 to 858, `init/setup/run.test.ts` from 984 to 1,179 and `hook/hook.test.ts` from 809 to 810.
- If `main` grows an admitted test file or takes another over 600 before merge, run `node tools/gate/checks/ratchet.mjs update` again on the merged tree. The gate checks the files against this branch's recorded values, not just the extra counts the config change allows.
- Admitted instead of shortened, the ticket's default. Splitting the 20 files is follow-up work.

## Untested until merge

- The `gate` job on GitHub judging this PR with `main`'s `tools/` and bundle, where `ratchet.mjs` admits the config change by linting the tree a second time with the merge base's `eslint.config.ratchet.js` and passing that report as `--admit-from` (#782). This branch changes only the header comment of `ratchet.mjs` and its test under `tools/`, so the local runs used the same judge code as `main`.
