---
covers:
  - "packages/eslint-plugin/src/rules/no-derived-create-effect*"
  - "fixtures/eslint-plugin/solid/**"
  - "fixtures/eslint-plugin/solid-preset.config.mjs"
last_verified: 2026-12-10
status: verified
---

# eslint-solid-preset

## Sub-features

- `configs.solid` of `@aletha/eslint-plugin` (`packages/eslint-plugin/src/index.ts`) is a flat
  config named `aletha/solid` that registers the plugin as `aletha` and sets
  `aletha/no-derived-create-effect` to `error`. Like `configs.node` it has no `files` and no
  `ignores`, and it stacks with the other presets: all register the same plugin object. The
  plugin's `index.ts`, `message-contract.ts` and `plugin.test.ts` belong to feature
  `eslint-node-preset`; `messageContract` checks every preset, `solid` included.
  `eslint-plugin-solid` is not part of the preset: its 0.20 line targets Solid 1 (`solid-js`
  `latest` is 2.0) and its messages name no fix.
- `aletha/no-derived-create-effect` (`meta.type: "problem"`, no options, no autofix, no
  suggestion: whether `createMemo`, a function or a writable derived signal fits is the author's
  call) reports a call of `createEffect`, `createRenderEffect`, `createComputed` (Solid 1) or
  `createTrackedEffect` (Solid 2's single-phase effect, kept for migration), at the call, when it
  comes from `solid-js` or `solid-js/store` by scope analysis: imported by name, renamed
  (`import { createEffect as ce }`), by a string name, or a member of a namespace import
  (`Solid.createEffect`); TypeScript's `as`, `!` and `satisfies` around the callee, the effect
  function, a setter or a `createSignal(…)` change nothing. The effect function is, in this order:
  Solid 2's second argument when it is a function or the `effect` of an `EffectBundle` without an
  `error` handler (it gets the computed value untracked); the function inside Solid 1's
  `on(deps, fn)` from Solid (untracked too); or the first argument, which Solid tracks. Reported
  only when that function, synchronous and not a generator, does nothing but call setters: its
  expression body, or every statement of its non-empty block body, with comma sequences and
  `void` unwrapped, is a call `setX(…)` of a variable that scope analysis
  finds declared as the second element of an array pattern initialised with Solid's
  `createSignal(…)` or `createStore(…)`; every such call has arguments, none of them a function;
  in a tracked function the arguments read state (they hold a call or a member access:
  `first()`, `props.name`, `list().length`), in an untracked one they read the value Solid hands
  in (the first parameter, destructured too). The message names the effect by its Solid name and
  the first setter by its local name. Calls inside components and nested functions are found too,
  in `.js`, `.jsx`, `.ts` and `.tsx`.
- Not reported: an effect function with any other statement (a function that is no setter, a
  `localStorage` write, a `console` call, a DOM write, a variable declaration), a conditional
  setter (`if (a()) setB(…)`, `a() && setB(…)`, `setB?.(…)`), an `async` or generator function,
  an empty one, an effect passed by name, a setter without arguments, with only constants or
  plain variables in a tracked effect (`setReady(true)`: nothing to derive from), with an updater
  function (`setCount((c) => c + 1)`, and Solid 2's draft form `setStore((s) => { … })`), a Solid
  2 effect phase that ignores the computed value or reads its second parameter (the previous
  value), an effect that calls Solid's `untrack` (a snapshot), `on(…, { defer: true })` (the
  setter's own initial value stands until the first change), an effect that reads anywhere in its
  call the getter or store paired with a setter it calls (`setCount(Math.min(count(), 10))`
  clamps its own source, a loop Solid's docs warn about), an effect whose setter code outside the
  call also uses (called, passed or exported: a draft of a prop that an `onInput` edits, the
  Solid 1 idiom `createComputed(() => setDraft(props.value))`, is writable state, and Solid 1 has
  no writable derived signal), a Solid 2 `EffectBundle` with an `error` handler (it may do
  outside work), a setter from a prop, a parameter, an
  object pattern or another module's `createSignal`, a getter called like a setter, a local
  `createEffect` or one imported from another module (`./effects.js`, `solid-js/web`), type-only
  imports (`import type`, `import { type createEffect }`, `import { type createSignal }`),
  `createMemo` itself, `onMount` and `onSettled`.
- Known false positives, reported on purpose since the rule has no type information: a tracked
  effect whose arguments call or read something Solid does not track (`setStamp(Date.now())`,
  `setEl(document.querySelector(…))`), which `createMemo` would not refresh. A draft of a prop
  that only the effect sets is reported: nothing else writes it, so `createMemo` fits.
- Out of reach: Solid 2's draft-style store setter (`setStore((s) => { s.full = … })`) and every
  updater function, which may accumulate; a store write whose value reads the same store
  (`setState("total", state.a + state.b)`, exempt like a clamp); setters of
  `createOptimistic`/`createOptimisticStore` and of `createSignal` taken through a value the
  rule cannot follow (`const s = createSignal(); s[1](…)`); an effect taken through such a value
  (`const { createEffect } = Solid`); a conditional derivation (`setB(a() ? x() : y())` is
  reported, `if (a()) setB(x())` is not); and an effect that derives through a local variable
  first. Two effects that each only set the same setter (`createEffect(() => setX(a()))` and
  `createEffect(() => setX(b()))`) exempt each other, on purpose: a signal with two writers is
  writable state, not one derivation. A reference to a setter only in a type (`typeof setX`)
  does not count as a use outside the effect.
- Message, with the Solid name of the effect and the first setter's local name: "`createEffect()`
  only sets `setFullName`. Fix: derive the value with `createMemo(() => …)` or a plain function
  `() => …` (in Solid 2 a writable derived signal `createSignal(() => …)`); keep effects for work
  outside Solid's state (the DOM, storage, logging)."

## How to get to it (user POV)

A consumer's flat config imports the plugin and adds both presets; `.jsx` needs JSX on in the
parser options, `.tsx` `typescript-eslint`'s parser. The fixture config
`fixtures/eslint-plugin/solid-preset.config.mjs` is that consumer for JSX:

    import aletha from "../../packages/eslint-plugin/src/index.ts";

    export default [
      {
        files: ["**/*.jsx"],
        languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      },
      aletha.configs.node,
      aletha.configs.solid,
    ];

From the repo root, `pnpm exec eslint --config fixtures/eslint-plugin/solid-preset.config.mjs fixtures/eslint-plugin/solid/effects.jsx`
prints four errors, each ending in `aletha/no-derived-create-effect`, and exits 1; on
`fixtures/eslint-plugin/solid/clean.jsx` it prints nothing and exits 0. This repo has no Solid
code and no Solid dependency: the rule reads import sources and scope only, and nothing here
loads the preset but the fixtures. The promoted bundle `tools/vendor/eslint-plugin.mjs` gets the
preset with the next routine promote (`docs/architecture/eslint-plugin.md`).

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs eslint-solid-preset`. It runs the repo's
ESLint (`node_modules/eslint/bin/eslint.js`) from the repo root with
`--config fixtures/eslint-plugin/solid-preset.config.mjs --format json` (ESLint writes nothing, so
there is no temp copy) and asserts exact reports, all `aletha/no-derived-create-effect`, each
message containing ``. Fix: derive the value with `createMemo(``:

- `fixtures/eslint-plugin/solid/effects.jsx` exits 1 with `13:3 createEffect() setFullName`
  (Solid 1, an expression body), `14:3 createRenderEffect() setInitials` (renamed import, a block
  body), `17:3 createEffect() setState` (Solid 2's two phases through a namespace import, two
  store writes from `solid-js/store`) and `24:3 createEffect() setShout` (`on`); its effect that
  writes `localStorage` is not reported.
- `fixtures/eslint-plugin/solid/clean.jsx` (`createMemo`, a plain function, a writable derived
  signal, an effect that writes `localStorage`, an `async` one that saves, a clamp of its own
  signal, `untrack`, `on` with `defer: true`, a conditional setter, a `createEffect` from
  `./effects.js`) exits 0 with no message.

## Gotchas

- The stacked `node` preset reports comments, timers and swallowing `catch` clauses: the fixtures
  have none, so every report is `aletha/no-derived-create-effect`; a comment added to a fixture
  changes the driver's expected reports.
- This repo's `lint` (`eslint.config.js`) does not lint `.jsx`, so the fixtures' imports and
  globals (`localStorage`, `fetch`) are never checked by it.
- Nothing installs or type-checks the fixtures' imports (`solid-js`): they are text for ESLint
  only.
- ESLint's stylish output drops the message's final full stop; the JSON output keeps it.
