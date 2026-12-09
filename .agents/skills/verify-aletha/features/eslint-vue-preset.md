---
covers:
  - "packages/eslint-plugin/src/rules/no-derived-watch*"
  - "fixtures/eslint-plugin/vue/**"
  - "fixtures/eslint-plugin/vue-preset.config.mjs"
last_verified: 2026-12-09
status: verified
---

# eslint-vue-preset

## Sub-features

- `configs.vue` of `@aletha/eslint-plugin` (`packages/eslint-plugin/src/index.ts`) is a flat
  config named `aletha/vue` that registers the plugin as `aletha` and sets
  `aletha/no-derived-watch` to `error`. Like `configs.node` it has no `files` and no `ignores`,
  and it stacks with the other presets: all register the same plugin object. The plugin's
  `index.ts`, `message-contract.ts` and `plugin.test.ts` belong to feature `eslint-node-preset`;
  `messageContract` checks every preset, `vue` included.
- `aletha/no-derived-watch` (`meta.type: "problem"`, no options, no autofix, no suggestion: which
  `computed` fits is the author's call) reports a call of `watch`, `watchEffect`,
  `watchPostEffect` or `watchSyncEffect`, at the call, when the watcher comes from Vue: imported
  by name from `vue`, `#imports` (Nuxt's explicit auto-import module), `@vue/runtime-core`,
  `vue-demi` or `@vue/composition-api` (all four), or `@vue/reactivity` (only `watch`, the one
  it exports), also renamed, also a string name `{ "watch" as w }`; a member of a namespace
  import of one of those modules (`Vue.watch`, `Vue["watchEffect"]`); or, since Nuxt
  auto-imports them, one of those names that resolves to no variable or to a global the config
  declares (`languageOptions.globals`). Reported only when the callback (the second argument of
  `watch`, the first of the others), an arrow function or function expression, also behind
  TypeScript's `as`, `!` or `satisfies`, does nothing but write refs: its expression body, or
  every statement of its non-empty block body, is an assignment `<target>.value = …` (also
  `<target>["value"]`), with `as`, `!` and `satisfies` around the target ignored, whose right
  side does not read the target. A read is the same source text whose root identifier resolves
  to the same variable, so a nested parameter reusing the ref's name
  (`total.value = list.reduce((total, p) => total + p, 0)`, `x.value = l.map((x) => x * 2)`) is
  no read and stays reported. Calls inside nested functions (`setup()`) are found too.
- Not reported: a callback with any other statement (a function call, a `localStorage` write, a
  `console` call, a variable declaration), an `async` or generator callback (an `await` needs
  one), an empty callback, an accumulator, which `computed` cannot express: a right side that
  reads the ref it writes (`count.value = count.value + 1`,
  `history.value = [...history.value, v]`), a compound assignment or update
  (`count.value += 1`, `count.value++`); a `watch` that writes back into what it watches, its
  first argument reading a target (`watch(count, (v) => { count.value = Math.min(v, 10); })`,
  `watch([count, limit], …)`, `watch(() => text.value, …)`: clamping or normalising its own
  source); a `watch` callback that reads its second parameter, the old value
  (`(n, old) => { delta.value = n - old; }`, destructured too); a `watch` with the option
  `{ once: true }` (a snapshot); a DOM write through a template ref
  (`inputEl.value.value = t`, `input.value!.value = t`); a write that is no `.value`
  (`state.x = …`, `document.title = …`), a callback passed by name, the getter of `watch` (its
  first argument), a local function, variable or parameter named like a watcher, an import from
  another module (`node:fs`'s `watch`, `./watch.js`), a watcher a module does not export
  (`watchEffect` from `@vue/reactivity`), a namespace import of another module, other members of
  Vue's namespace, type-only imports (`import type`, `import { type watch }`), and `computed`
  itself.
- Known false positives, reported on purpose since the rule has no type information: a local
  draft of a prop (`const draft = ref(props.v); watch(() => props.v, (v) => { draft.value = v; })`,
  where a writable `computed` or a `key` on the component is the fix the message offers); a right
  side that reads state Vue does not track (`stamp.value = Date.now()`,
  `el.value = document.querySelector(…)`), which `computed` would not refresh; and a DOM element
  held in a plain variable (`input.value = t` where `input` is the element, not a ref). Calls on
  the right side stay reported, since most derive (`fullName.value = format(first.value)`).
- Out of reach: Vue 2's options API (`watch: { … }` in a component object), a `reactive` object
  written by property, a watcher whose callback derives through a local variable first, a watcher
  taken through a value the rule cannot follow (`const { watch } = Vue`), and an accumulator
  that reads the ref through a helper (`count.value = increment()`).
- Message, with the Vue name of the watcher and the first target shortened to its last member
  (`state.greeting` → `greeting`): "`watch()` only writes derived state into `fullName`. Fix:
  derive it with `computed(() => …)`, or with a writable `computed({ get, set })`; keep watchers
  for work outside Vue's state (a request, storage, the DOM)."

## How to get to it (user POV)

A consumer's flat config imports the plugin and adds both presets; a `.vue` file's `<script>`
also needs `vue-eslint-parser` (the ratchet ticket of #688). The fixture config
`fixtures/eslint-plugin/vue-preset.config.mjs` is that consumer for JavaScript, and for
TypeScript through `typescript-eslint`'s parser:

    import tseslint from "typescript-eslint";
    import aletha from "../../packages/eslint-plugin/src/index.ts";

    export default [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      aletha.configs.node,
      aletha.configs.vue,
    ];

From the repo root, `pnpm exec eslint --config fixtures/eslint-plugin/vue-preset.config.mjs fixtures/eslint-plugin/vue/watchers.js`
prints four errors, each ending in `aletha/no-derived-watch`, and exits 1; on
`fixtures/eslint-plugin/vue/nuxt.ts` it prints one and exits 1; on
`fixtures/eslint-plugin/vue/clean.js` it prints nothing and exits 0. This repo has no Vue code and
no Vue dependency: the rule reads import sources and scope only, and nothing here loads the preset
but the fixtures. The promoted bundle `tools/vendor/eslint-plugin.mjs` gets the preset with the
next routine promote (`docs/architecture/eslint-plugin.md`).

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs eslint-vue-preset`. It runs the repo's
ESLint (`node_modules/eslint/bin/eslint.js`) from the repo root with
`--config fixtures/eslint-plugin/vue-preset.config.mjs --format json` (ESLint writes nothing, so
there is no temp copy) and asserts exact reports, all `aletha/no-derived-watch`, each message
containing ``. Fix: derive it with `computed(``:

- `fixtures/eslint-plugin/vue/watchers.js` exits 1 with `12:3 watch() fullName` (`watch`
  renamed to `observe`), `15:3 watchEffect() initials` (an expression body),
  `16:3 watchPostEffect() greeting` (a namespace member with a function expression writing two
  refs, the first held in an object) and `23:3 watchSyncEffect() length`; the `watch` that
  writes `localStorage` is not reported.
- `fixtures/eslint-plugin/vue/nuxt.ts` (a Nuxt composable: no import, `watch`, `watchEffect` and
  `ref` auto-imported) exits 1 with `4:3 watch() total`; its `watchEffect` that writes
  `document.title` is not reported.
- `fixtures/eslint-plugin/vue/clean.js` (`computed`, a writable `computed({ get, set })`, an
  `async` watcher that saves, a watcher that writes `localStorage`, `node:fs`'s `watch` named
  `watchFile` whose callback writes a ref, an appended history, a watcher that reads the old
  value) exits 0 with no message.

## Gotchas

- The stacked `node` preset reports comments, timers and swallowing `catch` clauses: the fixtures
  have none, so every report is `aletha/no-derived-watch`; a comment added to a fixture changes
  the driver's expected reports.
- This repo's `lint` (`eslint.config.js`) runs `no-undef` with Node's globals on every `.js`
  file, fixtures included, and lints no `.ts` file outside `packages/` and the root: the Nuxt
  auto-imports and the DOM live in `nuxt.ts` for that reason.
- Nothing installs or type-checks the fixtures' imports (`vue`): they are text for ESLint only.
- ESLint's stylish output drops the message's final full stop; the JSON output keeps it.
