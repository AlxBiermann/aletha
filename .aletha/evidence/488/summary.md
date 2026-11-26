## Summary

The test `packages/cli/src/init/gate-plan.test.ts` failed in every checkout where a reference fixture was installed: it copied the fixture with its git-ignored `node_modules` and then could not create its own `node_modules` link in the copy. The test now copies a reference fixture without the directories an install, a build or a drive leaves there, so it sees the same files in a fresh checkout and in an installed one. Only this test file changes; no product code changes.

## Changes

- The copy of a reference fixture in `gate-plan.test.ts` leaves out `node_modules`, `dist`, `coverage`, `.playwright-cli` (the directories the root `.gitignore` names) and `.next`, `out` (Next's default output directories).
- The link to this checkout's `node_modules` in the copy is unchanged; a developer's fixture install is not touched.
- Reproduced before the fix on the test file as `main` held it at the branch base (`57b6384`): the command of P2 (empty `node_modules/marker`, `.next` and `dist` directories in each fixture of a scratch copy; no real install is needed) exited 1 with `Tests 3 failed | 4 passed (7)` and, for each of the three fixtures, `Error: EEXIST: file already exists, symlink '…/node_modules' -> '…/reference-vite-react/node_modules'` (likewise `reference-next`, `reference-electron`). After the fix the same command exits 0 with `Tests 7 passed (7)`.

## After merge

none

## Risks and deviations

- The left-out directories are a list of names in the test, matched at every depth of the fixture. A fixture that later tracks a directory with one of these names would lose it in the copy; no reference fixture has one today.
- Other copies of a reference fixture were checked and need no change: `.agents/skills/verify-aletha/drivers/init-detect.mjs` already filters `node_modules`, `dist`, `.next`; `drivers/depcruise-electron-preset.mjs` copies three named files; `packages/cli/src/verify-skill/lint.test.ts`, `drivers/verify-install.mjs` and `copyFixture` in `scripts/drive.mjs` copy other fixtures, never one under `fixtures/reference`; nothing under `tools/` copies one.
- The driver `.agents/skills/verify-aletha/drivers/init-detect.mjs` keeps its own, shorter list (`node_modules`, `dist`, `.next`); it is outside this ticket's Scope and was not changed (review nit).

## Untested until merge

- The test on the Linux runner: it ran here on macOS only, once with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN` (7 passed).
