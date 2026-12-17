## Summary

The ticket asked that Git maintenance not race tests copying scratch repositories just after a commit. All 18 scoped test files now use the shared Git setup for new repositories and independent clones. The CLI and the user's Git settings are unchanged.

## Changes

- Disable automatic maintenance before the first commit in templates, one-off repositories, nested submodules and the unrelated proposal repository. Copies still reuse their templates and refresh the index.
- Configure the proposal clone, both shallow metrics clones and the partial clone before use. The partial-clone test still checks that rejection makes no network request.
- Check the real change-key cache with two different commit dates. The second checkout keeps the first base commit and both local settings, with a clean index despite edits in the first checkout.
- Re-drove `correct-propose`, `correct`, `evidence`, `level`, `metrics-changes`, `metrics-hotspots` and `metrics-summary` and refreshed their maps. P2 and P3 passed all 340 tests across the 18 files, including the break-rate cases from #990.

## After merge

none

## Risks and deviations

Scope gained `.aletha/baseline.json` on the issue before the update. Replacing three calls with one in `packages/cli/src/correct/correct.test.ts` required `node tools/gate/checks/ratchet.mjs update` to lower its measured `max-lines` from 1,106 to 1,104. No other value or count changed.

## Untested until merge

none
