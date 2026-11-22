## Summary

The ticket asked for the third MVP package, `@trellis/eslint-plugin`, with its first rule and the `node` preset (PRD G-1, "no imperative timers"). The plugin now exists under `packages/eslint-plugin`, runs from its `.ts` sources like `core` and `cli`, and its rule `no-imperative-timers` flags `setTimeout`, `setInterval` and `setImmediate` with a message that names the fix. This repo's own lint does not load the plugin yet: #170 bundles it for the gate and #171 turns the preset on through the ratchet.

## Changes

- New package `@trellis/eslint-plugin` (private, no build step): default export with `meta`, `rules` and `configs.node`, a flat config named `trellis/node` that registers the plugin as `trellis` and sets `trellis/no-imperative-timers` to `error` for every file the consumer lints.
- Rule `no-imperative-timers` (no options, no autofix): reports the global timers bare or through `globalThis`, `global` or `window` (also destructured), passed on (`promisify(setTimeout)`), and every way to take them from `timers`, `node:timers`, `timers/promises`, `node:timers/promises` (named, default, namespace and `promises` imports, re-exports, `import()`, `require()`, TypeScript's `import x = require(…)`). Scope analysis keeps a local `setTimeout` (parameter, variable, other import) out; `clearTimeout`, `AbortSignal.timeout(ms)`, `typeof setTimeout`, type positions and type-only imports pass. Its message: "`setTimeout` waits for a guessed duration. Fix: wait on the event, promise or callback that signals completion; for a deadline, pass `AbortSignal.timeout(ms)` to the call that waits."
- `messageContract(plugin)` lists every rule message without a `. Fix: ` part, every rule without messages, every preset rule the plugin does not define and a preset that does not register the plugin; a test holds the real plugin at zero findings.
- New dependency-cruiser rule `eslint-plugin-pure`: the plugin's source (tests excepted) may import only its own non-test source files, its `package.json`, `@trellis/core` through its entry, and `eslint` as a type-only import; anything else is rejected, including Node builtins, npm packages (also reached by a relative path), test files and other files of either package. A plugin test also requires `import type` / `export type` for `eslint`, because `import { type X }` still loads it at run time. `docs/architecture.md` lists the rule.
- A fixture flat config (`fixtures/eslint-plugin/node-preset.config.mjs`) with a violating and a clean file, and a `verify-trellis` driver and feature map `eslint-node-preset` that run the real ESLint over both.

## After merge

none

## Risks and deviations

- Three protected files, each required by the ticket: `packages/eslint-plugin/tsconfig.json` (the new package's TypeScript config, two lines like `packages/core/tsconfig.json`, so no Node types for the plugin source; matches `**/tsconfig*.json`), `.dependency-cruiser.cjs` (the new boundary rule `eslint-plugin-pure`, written as two entries of the same name: one allowing only the plugin's own non-test sources, its `package.json`, the `core` entry and `eslint`; one that allows `eslint` only as a type-only import), `pnpm-lock.yaml` (nine added lines: the importer `packages/eslint-plugin` with `eslint@10.15.0` and `typescript-eslint@8.73.0`, both already locked for the root; no new package, no install script).
- The rule reports every read of a global timer, not only calls: `promisify(setTimeout)` and `const wait = setTimeout` would otherwise slip through. The ticket was tightened before start to say so, and after the review to name the further import forms.
- Proof criterion P8 was added after the review: it shows the boundary rule rejecting an npm package, another package's files, a test file and a value import of `eslint`.
- Not caught: `self.setTimeout`, chains such as `window.window.setTimeout`, and a timer reached through a value the rule cannot follow statically.
- The preset exempts no files, tests included. A layer that may use timers is a config entry after the preset (`ignores`, or the rule `off` for its `files`).
- Until #170 ships the bundle, a consumer imports the plugin from `packages/eslint-plugin/src/index.ts` (Node 24 type stripping); a copy under `node_modules` would not load.

## Untested until merge

none
