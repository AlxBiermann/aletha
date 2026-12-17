## Summary

Use `fixtures/verify-generated/vue/verify-reference-app/` to check the Vue reference app in Chromium. The ticket asked for the result of following the installed generator without consulting earlier skills. All three features have recorded passes, and the fixture itself is unchanged.

## Changes

- Copied only the tracked Vue fixture into a fresh Git repository, installed its dependencies and ran `aletha verify install --root <copy>` using the checkout's `packages/cli/src/bin.ts`.
- Added `references/vue.md` to the generator and updated the `verify-install` map. The reference explains Vite's preview lock and tells the generator to recommend `pnpm install --frozen-lockfile --config.optimistic-repeat-install=false` to repair a missing dependency link or stale install marker. Regenerated the skill from step one in another clean copy.
- Recorded `counter`, `todos` and `dark-mode` with `aletha verify drive <feature> --record` against the production build. The drives check repeated clicks, blank submissions, ordered additions and which state survives a reload, including both theme colours.
- Copied the generated folder byte for byte, including the three run records. Added the local install, build and drive commands to `docs/architecture/reference-fixtures.md`.
- Kept the exact file and count checks in the install, init and update tests. The update drive now checks every expected generator path, including `references/vue.md`.

## After merge

none

## Risks and deviations

- Expanded the ticket Scope for the affected tests, shared expected file list, update driver, feature maps and required baseline reduction. Sharing the list reduced `packages/cli/src/init/setup/run.test.ts` from 1,179 to 1,173 measured lines. `node tools/gate/checks/ratchet.mjs update` lowered only that value; no counts changed.
- Review found that a normal repeat install can report success without repairing the install. In a fresh copy, doctor rejected both a newer `pnpm-workspace.yaml` and a missing `node_modules/vue` link, and passed after the prescribed repair in each case.
- Run drives serially in one checkout. Vite refused a second preview during exploration even on a different port.
- The browser runs are local. CI checks the records and rejection cases without the fixture's install; it does not repeat the browser journeys.

## Untested until merge

none
