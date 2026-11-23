---
covers:
  - "packages/eslint-plugin/src/rules/no-use-effect*"
  - "fixtures/eslint-plugin/react/**"
  - "fixtures/eslint-plugin/react-preset.config.mjs"
last_verified: 2026-11-23
status: verified
---

# eslint-react-preset

## Sub-features

- `configs.react` of `@trellis/eslint-plugin` (`packages/eslint-plugin/src/index.ts`) is a flat
  config named `trellis/react` that registers the plugin as `trellis` and sets
  `trellis/no-use-effect` to `error`. Like `configs.node` it has no `files` and no `ignores`, so
  by default there is no framework layer and an effect is reported in every file the consumer
  lints. The two presets compose: `[trellis.configs.node, trellis.configs.react]` registers the
  same plugin object twice, which ESLint accepts. The plugin's `index.ts`, `message-contract.ts`
  and `plugin.test.ts` belong to feature `eslint-node-preset`; `messageContract` checks every
  preset, `react` included.
- The framework layer is a config entry after the preset, never a rule option or an inline
  comment: `{ files: ["src/framework/**"], rules: { "trellis/no-use-effect": "off" } }`. ESLint
  matches the globs; the plugin may import no glob matcher (`eslint-plugin-pure`).
- `trellis/no-use-effect` (`meta.type: "problem"`, no options, no autofix, no suggestion: removing
  an effect changes behaviour) reports every read of `useEffect`, `useLayoutEffect` or
  `useInsertionEffect` taken from the module `react`: a call, a value passed on
  (`const run = useEffect`, `export { useEffect }`, `export default useEffect`), through a named
  import (also renamed, also `{ "useEffect" as x }`), or as a member of a default, namespace or
  `{ default as x }` import (`React.useEffect`, `React["useLayoutEffect"]`, a template-literal
  key, `const { useEffect } = React`, also renamed), also through TypeScript's `as`, `!` and
  `satisfies` around the module object (`(React as typeof React).useEffect`). It reports a
  re-export (`export { useEffect } from "react"`, also renamed) at the specifier, and
  `export * from "react"`, `export * as React from "react"`, `export { default } from "react"`
  and a local export of the module object (`export default React`, `export { React }`) as
  `react`, since they hand every hook on. An import is not reported by itself: an unused one runs
  no effect, and each use is one report. Scope analysis decides what comes from `react`: a local
  function, a parameter or an import from another module named `useEffect` is not reported. Not
  reported either: type-only imports, exports and re-exports (`import type`,
  `import { type EffectCallback }`, `export type { useEffect }`, `export { type useEffect }`,
  `export type * from "react"`), type positions (`React.EffectCallback`, `typeof React.useEffect`
  in a type), `typeof useEffect` as a run-time test, an assignment to `React.useEffect`,
  `useState`, `useSyncExternalStore`, `useEffectEvent`. It works with ESLint's default parser with
  `ecmaFeatures.jsx` and with `typescript-eslint`'s parser for `.ts` and `.tsx`.
- Out of reach: `require("react")`, a dynamic `import("react")`, TypeScript's
  `import React = require("react")` and `import sync = React.useEffect`, a global `React` without
  an import, an alias of the module object (`const R = React; R.useEffect`), `R.default.useEffect`
  on a namespace import, a rest element (`const { ...rest } = React; rest.useEffect()`), nested or
  `for…of` destructuring, a computed key that is not a literal (`React[name]`), and Preact
  (`preact/hooks`, `preact/compat`).
- Message, with the hook (`React.useEffect` for a member, `react` for a re-export of the whole
  module): "`useEffect` syncs a component with the outside world after render. Fix: compute the
  value during render, do the work in the event handler that causes it, or call a hook of the
  framework layer (for example `useSyncExternalStore` for a subscription, the router's loader for
  data); only files your ESLint config exempts from `trellis/no-use-effect` call effects."

## How to get to it (user POV)

A consumer's flat config imports the plugin, adds both presets and designates its framework layer
in an entry after them. The fixture config `fixtures/eslint-plugin/react-preset.config.mjs` is
that consumer:

    import tseslint from "typescript-eslint";
    import trellis from "../../packages/eslint-plugin/src/index.ts";

    export default [
      {
        files: ["**/*.{js,jsx,ts,tsx}"],
        languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      },
      trellis.configs.node,
      trellis.configs.react,
      {
        files: ["fixtures/eslint-plugin/react/framework/**"],
        rules: { "trellis/no-use-effect": "off" },
      },
    ];

From the repo root, `pnpm exec eslint --config fixtures/eslint-plugin/react-preset.config.mjs fixtures/reference/vite-react/src/App.jsx`
prints one error at `51:3` (the reference app's dark-mode `useEffect`), ending in
`trellis/no-use-effect`, and exits 1; on `fixtures/reference/vite-react/src/main.jsx` it prints
nothing and exits 0. This repo has no React code: nothing here loads the preset but the fixtures,
and the promoted bundle `tools/vendor/eslint-plugin.mjs` gets it with #287.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs eslint-react-preset`. It runs the repo's
ESLint (`node_modules/eslint/bin/eslint.js`) from the repo root with
`--config fixtures/eslint-plugin/react-preset.config.mjs --format json` (ESLint writes nothing, so
there is no temp copy) and asserts exact reports, all `trellis/no-use-effect`, each message
containing `. Fix: `:

- `fixtures/eslint-plugin/react/effects.jsx` exits 1 with `3:10 useInsertionEffect` (re-export),
  `7:3 useEffect` (named import, called in a component), `14:3 useLayoutEffect` (renamed import),
  `21:3 React.useInsertionEffect` (member of the default import) and `27:9 React.useEffect`
  (destructured from the default import; the alias's call is not reported again).
- `fixtures/eslint-plugin/react/effects.tsx` exits 1 with `5:1 react` (`export *`),
  `9:14 useEffect` (passed on as a value), `12:3 R.useLayoutEffect` (bracket member of a namespace
  import) and `25:3 R.useEffect` (dot member); the `import type`, the type position
  `typeof R.useEffect` and the alias's call are not reported.
- `fixtures/eslint-plugin/react/clean.tsx` (`useSyncExternalStore`, `useState`, a local function
  named `useEffect`, a type import) exits 0 with no message.
- `fixtures/eslint-plugin/react/framework/use-dark-mode.jsx` exits 0 with no message, and exits 1
  with exactly `5:3 useEffect` when the same file is linted with
  `--rule '{"trellis/no-use-effect":"error"}'`: the exemption is the config entry.
- `fixtures/reference/vite-react/src/App.jsx` exits 1 with exactly `51:3 useEffect`;
  `fixtures/reference/vite-react/src/main.jsx` exits 0 with no message (an ignored file would show
  a warning, so the file is really linted).

## Gotchas

- With `--config`, ESLint resolves `files` globs against the working directory, not the config
  file's folder: the layer entry `fixtures/eslint-plugin/react/framework/**` exempts the file only
  when ESLint runs from the repo root, as the driver does. A consumer's own `eslint.config.js` at
  its root writes `src/framework/**`.
- The stacked `node` preset reports comments and timers: the fixtures have neither, so every
  report is `trellis/no-use-effect`; a comment added to a fixture changes the driver's expected
  reports.
- The root lint config lints neither `.jsx` nor `.tsx`, and nothing type-checks the fixtures:
  `clean.tsx` imports `./framework/use-dark-mode.jsx` only to show a hook of the layer in use.
- The reference app's `package.json` and lockfile are protected: the driver only lints its
  `src/` files and changes nothing there.
- ESLint's stylish output drops the message's final full stop; the JSON output keeps it.
