## Summary

Ticket #825 asked for a `vue` preset in `@aletha/eslint-plugin` with the Vue counterpart of
`no-use-effect`. A consumer can now add `aletha.configs.vue` to a flat config. The rule
`aletha/no-derived-watch` then reports each Vue watcher whose callback does nothing but write
refs (`fullName.value = …`), since that state is derived and belongs in `computed`. Each report
names the fix: `computed(() => …)` or a writable `computed({ get, set })`.

## Changes

- New preset `configs.vue` (`aletha/vue`) turns `aletha/no-derived-watch` on as `error`. It sits
  next to `react` and `electron` and stacks with the other presets.
- The rule reports `watch`, `watchEffect`, `watchPostEffect` and `watchSyncEffect` imported from
  `vue` or a module that re-exports them (`#imports`, `@vue/runtime-core`, `vue-demi`,
  `@vue/composition-api`; `watch` from `@vue/reactivity`), named, renamed, or through
  `import * as Vue`, and the same names used without any import or declaration, as Nuxt
  auto-imports them, when the callback only assigns `.value` of refs. TypeScript's `as`, `!` and
  `satisfies` around a ref or the callback change nothing.
- It leaves alone a callback that does anything else (a call, a storage write, a `console` call,
  a variable), an `async` callback, an empty one, and what `computed` cannot replace: an
  accumulator (`count.value = count.value + 1` and `history.value = [...history.value, v]` are
  not reported, nor `count.value += 1` or `count.value++`), a `watch` that writes back into what
  it watches (`watch(count, (v) => { count.value = Math.min(v, 10); })`), a `watch` callback
  that reads its old value, `watch(…, { once: true })`, and a DOM write through a template ref
  (`input.value.value = t`). A parameter that only reuses the ref's name
  (`total.value = list.reduce((total, p) => total + p, 0)`) is no accumulator and stays reported.
  A local or foreign `watch` (`node:fs`), type-only imports and
  `computed` are not reported either.
- New fixtures `fixtures/eslint-plugin/vue/` and `vue-preset.config.mjs`, and a new feature map
  `eslint-vue-preset` with its driver. The `eslint-node-preset` map,
  `docs/architecture/eslint-plugin.md` and the stacked-presets test in `plugin.test.ts` now name
  the new preset.

## After merge

none

## Risks and deviations

- Besides `watchers.js` and `clean.js` the fixtures hold `nuxt.ts`, a Nuxt composable without
  imports: this repo's own `lint` runs `no-undef` on every `.js` fixture, so the auto-imported
  watcher lives in a `.ts` file, which that lint skips. The fixture config therefore also sets
  `typescript-eslint`'s parser for `.ts`. Scope already covered `fixtures/eslint-plugin/vue/**`.
- I edited the ticket's Goal openly after review: more Vue modules count as Vue's (`#imports`,
  `@vue/runtime-core`, `vue-demi`, `@vue/composition-api`, `watch` of `@vue/reactivity`), and
  accumulators, write-backs into the watched source, old-value reads, `{ once: true }` and
  template-ref DOM writes are not reported.
  The proof criteria did not change.
- Known false positives, kept on purpose since the rule has no type information: a local draft
  of a prop (`draft.value = v` watching `props.v`), a right side that reads state Vue does not
  track (`stamp.value = Date.now()`, `document.querySelector(…)`), and a DOM element in a plain
  variable (`input.value = t`). The rule does not exempt calls on the right side, since most of
  them derive (`fullName.value = format(first.value)`).
- `.vue` files need `vue-eslint-parser` in the consumer's config; this ticket proves the rule on
  JavaScript and TypeScript only, as the ticket says.
- The vendored bundle `tools/vendor/eslint-plugin.mjs` does not have the preset yet. The next
  routine promote adds it, and with it the bundle fixture config and the `PRESETS` entry the
  `eslint-plugin-bundle` drive needs (ticket #892, for `angular` and `vue`). Until then that
  drive fails for the new preset, as the ticket expected.

## Untested until merge

none
