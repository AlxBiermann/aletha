## Summary

Ticket #834 asked for a `solid` preset in `@aletha/eslint-plugin` with the Solid counterpart of
`no-use-effect`. A consumer can now add `aletha.configs.solid` to a flat config. The rule
`aletha/no-derived-create-effect` then reports each Solid effect whose function does nothing but
call signal or store setters with a derived value, since that state belongs in `createMemo` or a
plain function. Each report names the fix: `createMemo(() => …)`, a function `() => …`, or in
Solid 2 a writable derived signal `createSignal(() => …)`.

## Changes

- New preset `configs.solid` (`aletha/solid`) turns `aletha/no-derived-create-effect` on as
  `error`. It stacks with the other presets.
- The rule reports `createEffect`, `createRenderEffect`, `createComputed` and
  `createTrackedEffect` from `solid-js` (named, renamed, string-named or through
  `import * as Solid`) when the effect function only calls setters of Solid's `createSignal` or
  `createStore` (`solid-js` or `solid-js/store`) with a derived value. It covers Solid 1's
  single-phase form, Solid 1's `on(deps, fn)`, and Solid 2's two-phase form
  `createEffect(compute, effect)`, also with an `EffectBundle` `{ effect }`; comma sequences and
  `void` around setter calls change nothing.
- It leaves alone an effect with any other statement (a call that is no setter, a storage write,
  `console`, a DOM write), a conditional setter, an `async` effect, an empty one, a setter with
  no arguments or only constants, an updater function, a Solid 2 effect phase that ignores the
  computed value or reads the previous one, an `EffectBundle` with an `error` handler, `untrack`,
  `on(…, { defer: true })`, an effect that reads the signal it writes (a clamp), a setter that
  code outside the effect also uses (a draft of a prop that an input edits), setters from props,
  parameters or other modules, a local or foreign `createEffect`, type-only imports,
  `createMemo`, `onMount` and `onSettled`.
- New fixtures `fixtures/eslint-plugin/solid/` and `solid-preset.config.mjs`, and a new feature
  map `eslint-solid-preset` with its driver. The `eslint-node-preset` map,
  `docs/architecture/eslint-plugin.md` and the stacked-presets test in `plugin.test.ts` now name
  the new preset.

## After merge

none

## Risks and deviations

- I edited the ticket's Goal openly: `createTrackedEffect` (Solid 2's deprecated single-phase
  effect, the migration target of Solid 1's `createEffect`) and Solid 1's `on(deps, fn)` are
  reported too, and the cases `createMemo` cannot replace are listed as not reported (conditional
  setters, constants, updater functions, previous-value reads, `untrack`, `defer: true`, a write
  back into the signal the effect reads, a setter also used outside the effect, an
  `EffectBundle` with an `error` handler). The proof criteria did not change.
- Known false positives, kept on purpose since the rule has no type information: a tracked effect
  whose argument calls something Solid does not track (`setStamp(Date.now())`). A draft of a prop
  that only the effect sets is reported, since nothing else writes it and `createMemo` fits.
- Known gaps: Solid 2's draft-style store setter (`setStore((s) => { s.full = … })`) and every
  updater function are not reported; a store write that reads the same store
  (`setState("total", state.a + state.b)`) is exempt like a clamp; `createOptimistic` setters and
  values the rule cannot follow (`const { createEffect } = Solid`) are out of reach.
- `eslint-plugin-solid` stays out of the preset, as the ticket says: its 0.20 line targets Solid 1
  and its messages name no fix.
- The vendored bundle `tools/vendor/eslint-plugin.mjs` does not have the preset yet, so the
  `eslint-plugin-bundle` drive fails for `solid` until the next routine promote adds it, the
  bundle fixture config and the `PRESETS` entry, as the ticket expected.

## Untested until merge

none
