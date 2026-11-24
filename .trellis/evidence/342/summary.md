## Summary

The ESLint plugin `@trellis/eslint-plugin` gets a fourth preset, `test`, for PRD requirement G-5: a flaky test is fixed, not switched off, run again until it passes, or slept through. The preset turns on the new rule `trellis/no-flake-workarounds` and the existing `trellis/no-imperative-timers`. Each report names the fix at the cause: wait on the condition instead of a duration, fix or delete the test (with the reason in the commit message) instead of skipping it, and remove the race instead of retrying. Nothing in this repo uses the preset yet: #346 promotes the plugin and turns it on for this repo's tests.

## Changes

- New rule `trellis/no-flake-workarounds` with three reports. **Skipped:** `.skip`, `.todo`, `.fixme` anywhere in a test call's chain (`it.concurrent.skip`, `test.describe.skip`), `xit`/`xtest`/`xdescribe`/`xcontext`/`xspecify`, `skipIf(true)`/`runIf(false)` (and Bun's `todoIf`/`if`), and a `skip` or `todo` option set to `true` or a reason text. **Retried:** a `retry` or `retries` key that is not `0` in a test call's options, in Playwright's `test.describe.configure(…)` or in a `defineConfig`/`defineProject` from `vitest/config`, `vite` or `@playwright/test`; `jest.retryTimes(n)` and Mocha's `this.retries(n)`. **Slept:** `page.waitForTimeout(…)` (Playwright, Puppeteer) and `cy.wait(<milliseconds>)`.
- Test functions are recognised by what they are, not by their name: globals of vitest, Jest, Mocha and Cypress, and imports from `vitest`, `@jest/globals`, `node:test`, `bun:test` and `@playwright/test` (also renamed, or through a namespace import). A local function called `it` is never reported.
- A skip with a computed condition is not reported: `it.skipIf(process.platform === "win32")`, `{ skip: isWindows }` and Playwright's `test.skip(browserName === "webkit", "…")` say where a test can run. This repo's six `it.skipIf(…)` calls stay unreported. `.only`, `retry: 0`, `queue.skip()`, `{ retry: 3 }` given to an HTTP client and waits on a condition (`expect.poll`, `vi.waitFor`, `toPass`, `locator.waitFor()`, `cy.wait("@alias")`) are not reported either.
- Sleeps are split between the two rules: `setTimeout` and `timers/promises` sleeps stay with `no-imperative-timers`, and the new rule reports only the test runners' own sleep calls. A helper called `sleep` is not recognised by its name.
- Where the rule cannot see the value, it reports nothing: options or a config passed as a variable or spread, a test function stored in a variable (`test.extend(…)`), a runner loaded with `require()`. A `t.skip()` inside a test, a hand-written retry loop, `--retry` on a command line and a deleted test are out of a lint rule's reach. The feature map lists all of these.
- New preset `configs.test` (named `trellis/test`), with no `files` and no `ignores`. The consumer scopes it to its test files and runner configs. All four presets can be used together; a test lints one file with all four and gets one report from each.
- New fixtures, a fixture config, a driver and the feature map `eslint-test-preset`. The driver checks every report on `workarounds.ts` and that `clean.ts` lints clean. The map `eslint-node-preset` now names the fourth preset.

## After merge

none

## Risks and deviations

- Before start, I tightened the ticket against `main`. The Scope no longer adds a row to the feature map README, which has had no table since #294. The ticket now counts six `skipIf` calls in this repo, not three. It also adds the runner forms the original text left open: Mocha's `context`/`specify`/`xcontext`/`xspecify` and `this.retries(n)`, Bun's `if`/`todoIf`, `defineProject`, the default import of `node:test` and `@playwright/test`, and Playwright's conditional `test.skip(condition)`. A computed `skip` option is now treated like a computed `skipIf`, and `skipIf(false)` is not reported.
- The promoted bundle `tools/vendor/eslint-plugin.mjs` is not rebuilt here. Until #346 promotes the plugin, the `eslint-plugin-bundle` driver is red. It names three things: the bundle's exports differ from the sources (no `test` preset), `fixtures/eslint-plugin-bundle/test-preset.config.mjs` is missing, and no bundle fixture triggers `no-flake-workarounds`. #346 adds that bundle config, as #348 did for `react` and `electron`. The driver is not part of the gate. Its feature map needs no change, because it already says the bundle lags the sources until a promote.
- The rule is split into three modules (`no-flake-workarounds.ts`, `-roots.ts`, `-forms.ts`) to stay within the ratchet's size limits.

## Untested until merge

none
