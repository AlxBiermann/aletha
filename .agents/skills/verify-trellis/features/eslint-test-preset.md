---
covers:
  - "packages/eslint-plugin/src/rules/no-flake-workarounds*"
  - "fixtures/eslint-plugin/test/**"
  - "fixtures/eslint-plugin/test-preset.config.mjs"
last_verified: 2026-11-23
status: verified
---

# eslint-test-preset

## Sub-features

- `configs.test` of `@trellis/eslint-plugin` (`packages/eslint-plugin/src/index.ts`) is a flat
  config named `trellis/test` that registers the plugin as `trellis` and sets
  `trellis/no-flake-workarounds` and `trellis/no-imperative-timers` to `error` (PRD G-5: flaky
  tests are fixed, not skipped, retried or slept through). No `files`, no `ignores`: the consumer
  scopes it to its test files and test-runner configs. It stacks with `node`, `react` and
  `electron` (same plugin object; `src/plugin.test.ts`, feature `eslint-node-preset`, holds the
  four together).
- `trellis/no-flake-workarounds` (`meta.type: "problem"`, no options, no autofix, no suggestion:
  there is no mechanical fix for a flaky test) has three messages, `skipped`, `retried`, `slept`.
  Code: `no-flake-workarounds.ts` (the rule, `waitForTimeout`, Mocha's `this.retries`),
  `-roots.ts` (which bindings are a runner's), `-forms.ts` (what a use of one reports).
- Which bindings count, by scope analysis (a parameter, variable or import from elsewhere of the
  same name is never one; a type-only import is none):

  | Runner                | Recognised as                                                                                                                                                                                                       |
  | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | vitest                | `it`, `test`, `describe`, `suite` imported from `vitest` (named, renamed, members of a namespace or default import) or as globals (`globals: true`); `defineConfig`, `defineProject` from `vitest/config` or `vite` |
  | Jest                  | the globals `it`, `test`, `describe`, `xit`, `xtest`, `xdescribe`, `jest`, or the same names from `@jest/globals`                                                                                                   |
  | Mocha                 | the globals `it`, `describe`, `context`, `specify`, `suite`, `test`, `xit`, `xdescribe`, `xcontext`, `xspecify`                                                                                                     |
  | `node:test`           | `it`, `test`, `describe`, `suite` from `node:test`; its default import is `test`                                                                                                                                    |
  | Bun                   | `it`, `test`, `describe`, `suite` from `bun:test`                                                                                                                                                                   |
  | Playwright            | `test` from `@playwright/test` (also its default import), `defineConfig` from it                                                                                                                                    |
  | Cypress               | the global `cy`; its `describe`/`it`/`context`/`specify` are the Mocha globals                                                                                                                                      |
  | Playwright, Puppeteer | any call of a member named `waitForTimeout`                                                                                                                                                                         |

- `skipped`, reported at the chain or option: a member chain from a test binding that holds
  `skip`, `todo` or `fixme` (`it.skip`, `it.concurrent.skip`, `test.describe.skip`,
  `it.skip.each(…)` once, `test.step.skip`; also through TypeScript's `as`, `!` and `satisfies`:
  `(it as Runner).skip`, `it!.skip`); `xit`, `xtest`, `xdescribe`, `xcontext`, `xspecify`;
  `skipIf(true)`, `todoIf(true)` (Bun), `runIf(false)`, `if(false)` (Bun); an options object of a
  test call (second or third argument) with `skip` or `todo` set to `true` or a non-empty text
  (`node:test`'s reason: `{ skip: "flaky" }`; `node:test` reads `""` as no skip). On Playwright's
  `test` itself, `skip(…)` and `fixme(…)` with a title, a test body as second or third argument
  (after the details), without arguments or with `true` are reported; with any other first argument
  (`test.skip(browserName === "webkit", "…")`, a callback) they are a condition and are not judged.
  `test.describe.skip` and `test.step.skip` have no conditional form: they are reported with any
  title. Not reported either: `skipIf(c)` / `runIf(c)` and `{ skip: c }` with a computed `c`
  (where the test can run), `skipIf(false)`, `{ skip: false }`, `.only`. The message shows the
  chain on one line (`describe\n  .skip` as `describe.skip`).
- `retried`, reported at the key or call: `retry` or `retries` whose value is not the literal `0`,
  an expression too (`process.env.CI ? 2 : 0`), in the options object of a test call (second or
  third argument), in the argument of `<test>.describe.configure(…)`, and at any depth of the object
  and array literals of the argument of `defineConfig(…)` / `defineProject(…)` (also the object an
  arrow `() => ({ … })` returns); `jest.retryTimes(n)` and Mocha's `this.retries(n)` in a `function`
  passed directly to a test call, `n` not the literal `0`. `this.retries()` without an argument
  reads the count and is not reported.
- `slept`, reported at the call: `<anything>.waitForTimeout(…)` (Playwright, Puppeteer; also with
  `?.` or a TypeScript cast) and `cy.wait(<number literal>)` on the global `cy`. How the two rules
  divide sleeps: `setTimeout`, `setInterval`, `setImmediate` and `timers/promises` (also
  `new Promise((resolve) => setTimeout(resolve, ms))`) are `trellis/no-imperative-timers`' reports,
  which the preset turns on as well; this rule reports only the runners' own sleep calls. A
  `sleep(ms)` helper is not recognised by its name: its `setTimeout` is reported where it is
  defined, if the preset lints that file.
- Not reported: waits on a condition (`expect.poll`, `vi.waitFor`, `toPass`, `locator.waitFor()`,
  `page.waitForResponse`, `cy.wait("@alias")`), the same names on objects that are no test binding
  (`queue.skip()`, `{ retry: 3 }` handed to an HTTP client or to a plugin call inside a config,
  retry keys in `it.each`'s table), `retry: 0`, `jest.retryTimes(0)`.
- What the rule cannot see, it does not report, rather than guess: options or a config passed as a
  variable or spread (`it("a", options, fn)`, `defineConfig(base)`), a config exported without
  `defineConfig` (`export default { retries: 2 }`), a test function held in a variable
  (`const slow = test.extend({…}); slow.skip(…)`, `const t = it`), a runner taken with `require()`,
  a `defineConfig` arrow with a block body.
- Out of reach of a lint rule: `ctx.skip()` / `t.skip()` / Mocha's `this.skip()` inside a test
  body (usually conditional at run time), a hand-written retry loop around an assertion, `--retry`
  or `--retries` on a command line and CI re-runs (the flake rate of `trellis metrics` counts
  those), and a deleted test: whether its commit says why (PRD G-5's last sentence) is a review
  matter.
- Messages, with the call or key:
  - `skipped`: "`describe.skip` switches a test off. Fix: make it pass by fixing the cause of the
    failure; a test that cannot run on a platform states the condition with
    `skipIf(<condition>)`; a test that is wrong is deleted, with the reason in the commit message."
  - `retried`: "`retry` runs a failing test again until it passes. Fix: find what differs between
    a passing and a failing run (shared state, order, time, a port) and remove it; keep `retry` at
    0."
  - `slept`: "`page.waitForTimeout` waits for a guessed duration. Fix: wait on the condition the
    test needs (a locator, a response, `expect.poll`)."

## How to get to it (user POV)

A consumer's flat config adds the preset for its test files and runner configs:

    import tseslint from "typescript-eslint";
    import trellis from "@trellis/eslint-plugin";

    export default [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      {
        ...trellis.configs.test,
        files: ["**/*.test.ts", "e2e/**/*.ts", "vitest.config.ts", "playwright.config.ts"],
      },
    ];

The fixture config `fixtures/eslint-plugin/test-preset.config.mjs` applies the preset to every
file it is given. From the repo root,
`pnpm exec eslint --config fixtures/eslint-plugin/test-preset.config.mjs fixtures/eslint-plugin/test/workarounds.ts`
prints six errors (five `trellis/no-flake-workarounds`, one `trellis/no-imperative-timers`) and
exits 1; on `fixtures/eslint-plugin/test/clean.ts` it prints nothing and exits 0. In this repo
nothing loads the preset yet: the gate's ratchet config ignores test files and loads the promoted
bundle `tools/vendor/eslint-plugin.mjs`, which gets `configs.test` with #346.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs eslint-test-preset`. It runs the repo's
ESLint (`node_modules/eslint/bin/eslint.js`) from the repo root with
`--config fixtures/eslint-plugin/test-preset.config.mjs --format json` (ESLint writes nothing, so
there is no temp copy) and asserts exact reports (`line:column rule messageId` and the call or key
the message names), each message containing `. Fix: `:

- `fixtures/eslint-plugin/test/workarounds.ts` exits 1 with `4:1 skipped describe.skip` (vitest
  import), `10:33 retried retry` (a test call's options), `14:27 retried retries`
  (`test.describe.configure` of Playwright), `17:9 slept page.waitForTimeout`,
  `18:34 trellis/no-imperative-timers imperativeTimer setTimeout` (a `setTimeout` promise sleep,
  the other rule's report) and `22:1 skipped xit` (global).
- `fixtures/eslint-plugin/test/clean.ts` (a `skipIf` with a platform condition, `expect.poll`,
  `vi.waitFor`, `retry: 0`, `queue.skip()`) exits 0 with no message.

## Gotchas

- The fixtures are `.ts` and not named `*.test.ts`: the root lint config does not lint them and
  vitest does not run them; nothing type-checks them (`charge`, `queue` and `server` are
  undeclared).
- The promoted bundle lags: `eslint-plugin-bundle` compares the bundle's exports with the
  sources' and requires `fixtures/eslint-plugin-bundle/test-preset.config.mjs`, so it is red from
  this preset's merge until #346 promotes the plugin and adds that config. It is not part of the
  gate. `workarounds.ts` holds a `setTimeout` sleep so that each rule of the preset reports on its
  fixtures, as that driver demands.
- `RuleTester` reports a `skipped` case's column at the chain's start (`v.describe.skip` at `v`),
  a `retried` option at its key and a call at its callee's start.
- ESLint's stylish output drops the message's final full stop; the JSON output keeps it.
