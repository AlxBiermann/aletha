## Summary

The ticket asked for the third MVP package, `@trellis/eslint-plugin`, with its first rule and the `node` preset (PRD G-1, "no imperative timers"). The plugin now exists under `packages/eslint-plugin`, runs from its `.ts` sources like `core` and `cli`, and its rule `no-imperative-timers` flags `setTimeout`, `setInterval` and `setImmediate` with a message that names the fix. This repo's own lint does not load the plugin yet: #170 bundles it for the gate and #171 turns the preset on through the ratchet.

## Changes

- New package `@trellis/eslint-plugin` (private, no build step): default export with `meta`, `rules` and `configs.node`, a flat config named `trellis/node` that registers the plugin as `trellis` and sets `trellis/no-imperative-timers` to `error` for every file the consumer lints.
- Rule `no-imperative-timers` (no options, no autofix): reports the global timers bare or through `globalThis`, `global` or `window`, passed on (`promisify(setTimeout)`), and imports, re-exports, `import()` and `require()` of `timers`, `node:timers`, `timers/promises`, `node:timers/promises`. Scope analysis keeps a local `setTimeout` (parameter, variable, other import) out; `clearTimeout`, `AbortSignal.timeout(ms)`, `typeof setTimeout` and type-only imports pass. Its message: "`setTimeout` waits for a guessed duration. Fix: wait on the event, promise or callback that signals completion; for a deadline, pass `AbortSignal.timeout(ms)` to the call that waits."
- `messageContract(plugin)` lists every rule message without a `. Fix: ` part, every rule without messages and every preset rule the plugin does not define; a test holds the real plugin at zero findings.
- New dependency-cruiser rule `eslint-plugin-pure`: the plugin's source may import no Node builtin and no npm package except type-only imports of `eslint` (tests excepted), so it can run wherever ESLint runs and be bundled later. `docs/architecture.md` lists it.
- A fixture flat config (`fixtures/eslint-plugin/node-preset.config.mjs`) with a violating and a clean file, and a `verify-trellis` driver and feature map `eslint-node-preset` that run the real ESLint over both.

## After merge

none

## Risks and deviations

- Three protected files, each required by the ticket: `packages/eslint-plugin/tsconfig.json` (the new package's TypeScript config, two lines like `packages/core/tsconfig.json`; matches `**/tsconfig*.json`), `.dependency-cruiser.cjs` (the new boundary rule `eslint-plugin-pure`, written as two entries of the same name: one for builtins and npm packages, one that allows `eslint` only as a type-only import; unresolvable imports count as npm packages), `pnpm-lock.yaml` (nine added lines: the importer `packages/eslint-plugin` with `eslint@10.15.0` and `typescript-eslint@8.73.0`, both already locked for the root; no new package, no install script).
- The rule reports every read of a global timer, not only calls: `promisify(setTimeout)` and `const wait = setTimeout` would otherwise slip through. The ticket was tightened before start to say so, and to cover re-exports, `import()` and `require()`.
- The preset exempts no files, tests included. A layer that may use timers is a config entry after the preset (`ignores`, or the rule `off` for its `files`).
- Until #170 ships the bundle, a consumer imports the plugin from `packages/eslint-plugin/src/index.ts` (Node 24 type stripping); a copy under `node_modules` would not load.

## Untested until merge

none
