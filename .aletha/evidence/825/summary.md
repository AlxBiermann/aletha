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
  `vue` (named, renamed, or through `import * as Vue`), and the same names used without any
  import or declaration, as Nuxt auto-imports them, when the callback only assigns `.value` of
  refs. TypeScript's `as`, `!` and `satisfies` around a ref or the callback change nothing.
- It leaves alone a callback that does anything else (a call, a storage write, a `console` call,
  a variable), an `async` callback, an empty one, `count.value += 1` and `count.value++`, a local
  or foreign `watch` (`node:fs`), type-only imports and `computed`.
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
- Compound assignments and updates (`count.value++`) and `async` callbacks are not reported on
  purpose: they count changes or wait for work, which `computed` cannot replace.
- `.vue` files need `vue-eslint-parser` in the consumer's config; this ticket proves the rule on
  JavaScript and TypeScript only, as the ticket says.
- The vendored bundle `tools/vendor/eslint-plugin.mjs` does not have the preset yet. The next
  routine promote adds it, and with it the bundle fixture config and the `PRESETS` entry the
  `eslint-plugin-bundle` drive needs. Until then that drive fails for the new preset, as the
  ticket expected.

## Untested until merge

none
