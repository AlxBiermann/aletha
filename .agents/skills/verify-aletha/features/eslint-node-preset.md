---
covers:
  - "packages/eslint-plugin/src/index.ts"
  - "packages/core/src/message-contract.ts"
  - "packages/eslint-plugin/src/plugin.test.ts"
  - "packages/eslint-plugin/src/rules/no-comments*"
  - "packages/eslint-plugin/src/rules/no-imperative-timers*"
  - "packages/eslint-plugin/src/rules/no-swallowed-catch*"
  - "fixtures/eslint-plugin/node/**"
  - "fixtures/eslint-plugin/node-preset.config.mjs"
last_verified: 2026-12-18
status: verified
---

# eslint-node-preset

## Sub-features

- `@aletha/eslint-plugin` (`packages/eslint-plugin/src/index.ts`, default export; published as
  `eslint-plugin-aletha`) is an ESLint 10 plugin: `meta` (`name` `eslint-plugin-aletha`, the
  npm name, and `version` from its `package.json`), `rules`, `configs.node`,
  `configs.react` (feature `eslint-react-preset`), `configs.electron` (feature
  `eslint-electron-preset`), `configs.angular` (`no-unmanaged-subscribe` and
  `no-derived-state-effect`, feature `eslint-angular-preset`), `configs.vue`
  (feature `eslint-vue-preset`), `configs.solid` (feature `eslint-solid-preset`) and
  `configs.test` (feature `eslint-test-preset`). `configs.node` is
  a flat config named `aletha/node` that registers the plugin as `aletha` and sets
  `aletha/no-comments`, `aletha/no-imperative-timers` and `aletha/no-swallowed-catch` to `error`. The preset has no `files`
  and no `ignores`: it applies to every file the consumer's config lints, tests included. All seven
  presets register the same plugin object, so they stack in one config.
- `aletha/no-imperative-timers` (no options, no autofix) reports a read of the global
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
- `aletha/no-swallowed-catch` (no options, no autofix, no suggestion) reports a `catch` clause,
  at the clause, when its block contains no `throw` and it either has no binding (`catch {`,
  an empty `catch {}` too) or its binding is never read (scope analysis; a read inside a nested
  function counts, assigning the binding does not, a destructured binding counts as read when any
  of its names is read). A `throw` in a nested block counts, and so does one in the handler or
  `finally` of a nested `try` or in the block of a nested `try` without a handler. A `throw` in a
  nested function or class static block does not count (it runs later, if at all), nor does one
  in the protected block of a nested `try` with a handler (that handler catches it). Not reported:
  `catch (error) { if (error.code !== "ENOENT") throw error; return null; }`,
  `catch { throw new Error("…") }`, `catch (error) { return { error: String(error) }; }`,
  `new Error("…", { cause: error })`. A `finally` next to the `catch` changes nothing. Out of
  reach: promise `.catch(() => …)` handlers, and a binding read only to discard it
  (`void error`).
- Message: "This `catch` swallows every error, not only the one it expects. Fix: let the error
  pass; or catch the one expected failure (test its `code` or type and rethrow the rest) and
  return a result that names it."
- `aletha/no-comments` (no options, no autofix, no suggestion: deleting a comment loses its
  information) reports every line and block comment, JSDoc included, once per comment at the whole
  comment (start and end; a multi-line block is one report), so the ratchet's count per rule and
  file is the file's number of comments. Comments inside JSX (`{/* … */}`) and inside a template
  literal's `${}` are comments; strings, template text, regular expressions and JSX text that look
  like comments are not. A shebang has type `Shebang` in `getAllComments()` and is never reported.
  Allowed, each only in the form TypeScript reads it: a `/// <reference …/>` before the first token
  (tag in any case, as TypeScript lowercases it; after code, or with two slashes or in a block, it
  is an ordinary comment), and a `@ts-expect-error` comment (`//` or `///` line
  starting with it, or a block whose last line starts with it after `/` and `*`; TypeScript's own
  patterns), with or without a description. Neither exemption applies in an Angular template:
  `<!-- @ts-expect-error -->` is a comment, both in external HTML and in the component's
  inline template (`packages/cli/src/init/gate-plan.test.ts`). Reported, since the PRD names no exception and each
  has a home outside the file: `eslint-` directives, `/* global */`, `@ts-ignore`, `@ts-nocheck`,
  `@ts-check`, `/// <amd-module …/>`, `// @vitest-environment …`, `/*! … */` licence headers and
  JSDoc on exports. A file that needs them gets the rule `off` in a config entry after the preset.
- Message: "Comments drift from the code they describe. Fix: say it in code (a clearer name, an
  extracted function, a type, or a test that pins the behaviour); put a tool setting in the tool's
  config; record the reason for a decision in the commit message or the architecture doc."
- `messageContract(plugin)` (`packages/core/src/message-contract.ts`, exported from
  `@aletha/core`, which also exports its per-rule check `messageFindings(id, messages)` that the
  ast-grep rules' test holds their SARIF messages to) lists every rule message without
  `. Fix: ` and text after it, every rule without `meta.messages`, and for every preset in
  `configs` (`node`, `react`, `electron`, `angular`, `vue`, `solid`, `test`) each rule id that is not one of the plugin's rules under
  the prefix the preset registers it as, and a preset that does not register the plugin, each
  finding starting with `configs.<name>:`; `src/plugin.test.ts` holds it at zero findings, pins
  the seven presets, lints one file with `node`, `react`, `electron`, `vue`, `solid` and `test` stacked (one
  report of each preset's rule; `angular` needs `typescript-eslint`'s parser for decorators and
  is linted in its own feature),
  shows that a second, different plugin object under `aletha` fails ESLint's config validation,
  and holds the sources to `import type` for `eslint`.

## How to get to it (user POV)

A consumer's flat config imports the plugin and spreads nothing: `configs.node` is one config
object. In this repo the entry is the source file, loaded by Node >= 24 through type stripping (a
relative path, or `@aletha/eslint-plugin` as a workspace dependency); this repo's gate config
`eslint.config.ratchet.js` loads the promoted bundle `tools/vendor/eslint-plugin.mjs` instead
(#171, feature `eslint-plugin-bundle`):

    import tseslint from "typescript-eslint";
    import aletha from "../../packages/eslint-plugin/src/index.ts";

    export default [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      aletha.configs.node,
    ];

From the repo root, `pnpm exec eslint --config fixtures/eslint-plugin/node-preset.config.mjs fixtures/eslint-plugin/node/timers.ts`
prints four errors, each ending in `aletha/no-imperative-timers`, and exits 1; on
`fixtures/eslint-plugin/node/comments.ts` it prints three errors ending in `aletha/no-comments`
and exits 1; on `fixtures/eslint-plugin/node/catches.ts` it prints three errors ending in
`aletha/no-swallowed-catch` and exits 1; on `fixtures/eslint-plugin/node/clean.ts` it prints
nothing and exits 0. A layer that may use timers, comments or a swallowing `catch` is a config
entry after the preset (`ignores`, or the rule `off` for its `files`). In this repo the gate check
`ratchet` runs the preset from the promoted bundle (`eslint.config.ratchet.js`, #171), with
`aletha/no-swallowed-catch` on (its existing violations admitted by #769) and `aletha/no-comments`
off until the owner decides on #16; the regular `lint` (`eslint.config.js`) does
not load the plugin.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs eslint-node-preset`. It runs the repo's
ESLint (`node_modules/eslint/bin/eslint.js`) from the repo root with
`--config fixtures/eslint-plugin/node-preset.config.mjs --format json` (ESLint writes nothing, so
there is no temp copy) and asserts: `fixtures/eslint-plugin/node/timers.ts` exits 1 with exactly
the reports `1:10 setTimeout` (renamed import from `node:timers/promises`), `2:8 timers`
(namespace import of `timers`), `7:18 setInterval` (bare global) and
`16:3 globalThis.setTimeout`, all `aletha/no-imperative-timers`, each message containing
`. Fix: `; `timers.setImmediate(run)` through the imported namespace is not reported again.
`fixtures/eslint-plugin/node/comments.ts` exits 1 with exactly `2:1`, `5:1` and `7:31`, all
`aletha/no-comments` (a line comment, a JSDoc block, a trailing block); the top
`/// <reference types="node" />` and the `// @ts-expect-error` line are not reported.
`fixtures/eslint-plugin/node/catches.ts` exits 1 with exactly `4:5` (`catch {` returning a
fallback), `12:5` (an empty `catch {}`) and `18:5` (`catch (error)` never reading `error`), all
`aletha/no-swallowed-catch`, each message containing `. Fix: `; its last `catch (error)`, which
rethrows every error but `ENOENT`, is not reported.
`fixtures/eslint-plugin/node/clean.ts` (`AbortSignal.timeout`, `clearTimeout`, a parameter named
`setTimeout`, a `catch (error)` that rethrows what it does not expect, no comment) exits 0 with no
message.

## Gotchas

- The fixture config is not named `eslint.config.*`: ESLint 10 would discover such a file for
  every file below it, and `**/eslint.config.*` is a protected path.
- Node strips types only outside `node_modules`: the plugin loads from `packages/eslint-plugin/src`
  (directly or through pnpm's workspace symlink, whose real path is in the repo); a copy under
  `node_modules` fails with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. That is one reason the
  gate config `eslint.config.ratchet.js` loads the promoted bundle `tools/vendor/eslint-plugin.mjs`
  instead (#171).
- The rule tests run ESLint's `RuleTester` inside vitest (`RuleTester.describe`, `it`, `itOnly`
  set from vitest); TS cases use `typescript-eslint`'s parser. A new rule's test copies those three
  lines.
- `timers.ts`, `catches.ts` and `clean.ts` are comment-free, so `no-comments` reports nothing
  there; a comment added to any of them changes the driver's expected reports. `catches.ts` is
  timer-free and `timers.ts` catch-free for the same reason.
- The fixtures are never type-checked: the `@ts-expect-error` line in `comments.ts` only shows
  that the rule lets the directive through.
