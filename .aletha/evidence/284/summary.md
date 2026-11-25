## Summary

The ESLint plugin `@trellis/eslint-plugin` gets its second preset, `react`, with one rule,
`trellis/no-use-effect`: it reports `useEffect`, `useLayoutEffect` and `useInsertionEffect` from
`react` wherever a project's ESLint config has not exempted the file, and its message names the
fix (compute during render, use the event handler, or a hook of the framework layer). A project
marks its framework layer with a config entry after the preset that turns the rule off for those
files; by default there is no layer. This repo has no React code, so the preset is proven on
fixtures and on the Vite/React reference app, whose dark-mode effect it reports.

## Changes

- New rule `trellis/no-use-effect`: reports each call, read or passed-on value of the three effect hooks taken from `react` (named, renamed, `React.useEffect`, `React["useLayoutEffect"]`, destructured from `React`), each re-export of them, and `export * from "react"`; a local function or another module's `useEffect`, type-only imports and exports, and type positions are not reported. No autofix.
- New preset `configs.react` (named `trellis/react`): turns the rule on as an error, with no `files` and no `ignores`; it stacks with `configs.node`.
- A framework layer is designated in the consumer's own config: `{ files: ["src/framework/**"], rules: { "trellis/no-use-effect": "off" } }` after the preset.
- The message contract (every rule message names a fix, every preset rule exists in the plugin) now checks every preset, not only `node`.
- New fixtures, a fixture config that stacks `node` and `react` with a framework layer, and a driver `eslint-react-preset` that checks every report, the exemption and both reference app files.
- The `eslint-node-preset` feature map now covers only the files it drives, so later rules of the plugin do not need to touch it unless they change `index.ts`, `message-contract.ts` or `plugin.test.ts`.

## After merge

none

## Risks and deviations

- The driver `eslint-plugin-bundle` compares the promoted bundle `tools/vendor/eslint-plugin.mjs` with the plugin's sources. The bundle has no `react` preset yet, so that driver is expected to fail on `main` after this merge until #287 promotes the plugin. It is not part of the gate; this ticket does not run a promote.
- Beyond the ticket's list, these are also reported as `react`, since they hand every hook on: `export * as React from "react"`, `export { default } from "react"`, and a local export of the imported module object (`export default React`, `export { React }`). Members and destructurings are also found through TypeScript's `as`, `!` and `satisfies`. `typeof useEffect` at run time is not reported (it runs no effect), as `no-imperative-timers` treats `typeof setTimeout`.
- An import alone is not reported, only its uses: an unused import runs no effect, and each use is one report, so the reference app gets exactly one report.
- With `--config`, ESLint resolves `files` globs against the working directory: the fixture config's layer entry works when ESLint runs from the repo root (written into the feature map).
- Out of reach, as the ticket says: `require("react")`, dynamic `import("react")`, `import React = require("react")`, a global `React` without import, an alias of the module object, Preact. The review added a few more rare forms (`import sync = React.useEffect`, `R.default.useEffect`, rest and nested destructuring, a computed non-literal key); the feature map lists them all.

## Untested until merge

none
