---
covers:
  - "packages/eslint-plugin/src/**"
  - "fixtures/eslint-plugin/**"
last_verified: 2026-11-22
status: verified
---

# eslint-node-preset

## Sub-features

- `@trellis/eslint-plugin` (`packages/eslint-plugin/src/index.ts`, default export) is an ESLint 10
  plugin: `meta` (`name`, `version` from its `package.json`), `rules`, and `configs.node`, a flat
  config named `trellis/node` that registers the plugin as `trellis` and sets
  `trellis/no-imperative-timers` to `error`. The preset has no `files` and no `ignores`: it applies
  to every file the consumer's config lints, tests included.
- `trellis/no-imperative-timers` (no options, no autofix) reports a read of the global
  `setTimeout`, `setInterval` or `setImmediate`, bare or as a member of `globalThis`, `global` or
  `window` (dot, bracket, destructuring in a declaration, assignment or parameter default), a call
  as well as the function passed on (`promisify(setTimeout)`). It reports an import of one of the
  three names, a default import (also `{ default as x }`), a namespace import, `promises` of
  `timers`, a re-export, a dynamic `import()`, a `require()` and TypeScript's
  `import x = require(…)` of `timers`, `node:timers`, `timers/promises` or `node:timers/promises`,
  named by a string or a template literal without `${}`. Scope analysis decides what is global: a
  parameter, variable, import from elsewhere or script-level `var` of the same name is not
  reported. Not reported either: `typeof setTimeout`, `delete globalThis.setTimeout`, a type
  position (`ReturnType<typeof setTimeout>`, `typeof setTimeout.__promisify__`), an assignment
  (`globalThis.setTimeout = fake`), type-only imports, `clearTimeout` and friends,
  `AbortSignal.timeout(ms)`. Out of reach: `self.setTimeout`, chains such as
  `window.window.setTimeout`, and a timer taken through a value the rule cannot follow.
- Message, with the timer (or `globalThis.setTimeout`, or the module for a whole-module import):
  "`setTimeout` waits for a guessed duration. Fix: wait on the event, promise or callback that
  signals completion; for a deadline, pass `AbortSignal.timeout(ms)` to the call that waits."
- `messageContract(plugin)` (`src/message-contract.ts`) lists every rule message without
  `. Fix: ` and text after it, every rule without `meta.messages`, every `configs.node` rule id
  that is not one of the plugin's rules under the prefix the preset registers it as, and a preset
  that does not register the plugin; `src/plugin.test.ts` holds it at zero findings and holds the
  sources to `import type` for `eslint`.

## How to get to it (user POV)

A consumer's flat config imports the plugin and spreads nothing: `configs.node` is one config
object. Until the bundle of #170 the entry is the source file, loaded by Node >= 24 through type
stripping (a relative path, or `@trellis/eslint-plugin` as a workspace dependency):

    import tseslint from "typescript-eslint";
    import trellis from "../../packages/eslint-plugin/src/index.ts";

    export default [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      trellis.configs.node,
    ];

From the repo root, `pnpm exec eslint --config fixtures/eslint-plugin/node-preset.config.mjs fixtures/eslint-plugin/node/timers.ts`
prints four errors, each ending in `trellis/no-imperative-timers`, and exits 1; the same on
`fixtures/eslint-plugin/node/clean.ts` prints nothing and exits 0. A layer that may use timers is a
config entry after the preset (`ignores`, or the rule `off` for its `files`). This repo's own lint
does not load the plugin yet: #171 turns the preset on through the ratchet from the bundle of #170.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs eslint-node-preset`. It runs the repo's
ESLint (`node_modules/eslint/bin/eslint.js`) from the repo root with
`--config fixtures/eslint-plugin/node-preset.config.mjs --format json` (ESLint writes nothing, so
there is no temp copy) and asserts: `fixtures/eslint-plugin/node/timers.ts` exits 1 with exactly
the reports `1:10 setTimeout` (renamed import from `node:timers/promises`), `2:8 timers`
(namespace import of `timers`), `7:18 setInterval` (bare global) and
`16:3 globalThis.setTimeout`, all `trellis/no-imperative-timers`, each message containing
`. Fix: `; `timers.setImmediate(run)` through the imported namespace is not reported again.
`fixtures/eslint-plugin/node/clean.ts` (`AbortSignal.timeout`, `clearTimeout`, a parameter named
`setTimeout`) exits 0 with no message.

## Gotchas

- The fixture config is not named `eslint.config.*`: ESLint 10 would discover such a file for
  every file below it, and `**/eslint.config.*` is a protected path.
- Node strips types only outside `node_modules`: the plugin loads from `packages/eslint-plugin/src`
  (directly or through pnpm's workspace symlink, whose real path is in the repo); a copy under
  `node_modules` fails with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. That is why the gate
  will load the promoted bundle instead (#170, #171).
- The rule tests run ESLint's `RuleTester` inside vitest (`RuleTester.describe`, `it`, `itOnly`
  set from vitest); TS cases use `typescript-eslint`'s parser. A new rule's test copies those three
  lines.
- Both `.ts` fixtures are comment-free, so a later `no-comments` rule in the preset keeps
  `clean.ts` passing.
