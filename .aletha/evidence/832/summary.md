## Summary

Use `fixtures/verify-generated/vue/verify-reference-app/` to check the Vue reference app in Chromium. The ticket asked for the result of following the installed generator without consulting earlier skills. All three features have recorded passes, and the fixture itself is unchanged.

## Changes

- Copied only the tracked Vue fixture into a fresh Git repository, installed its dependencies and ran `aletha verify install --root <copy>` using the checkout's `packages/cli/src/bin.ts`. The installed skill needed no template fixes or Vue-specific reference.
- Recorded `counter`, `todos` and `dark-mode` with `aletha verify drive <feature> --record` against the production build. The drives check repeated clicks, blank submissions, ordered additions and which state survives a reload, including both theme colours.
- Copied the generated folder byte for byte, including the three run records. Added the local install, build and drive commands to `docs/architecture/reference-fixtures.md`.

## After merge

none

## Risks and deviations

- Run drives serially in one checkout. Vite refused a second preview during exploration even on a different port.
- The browser runs are local. CI checks the records and rejection cases without the fixture's install; it does not repeat the browser journeys.

## Untested until merge

none
