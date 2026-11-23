---
covers:
  - "tools/vendor/eslint-plugin.mjs"
  - "fixtures/eslint-plugin-bundle/**"
last_verified: 2026-11-22
status: verified
---

# eslint-plugin-bundle

## Sub-features

- `pnpm promote` (`tools/promote.mjs`) bundles `@trellis/eslint-plugin`
  (`packages/eslint-plugin/src/index.ts`, tsconfig `packages/eslint-plugin/tsconfig.json`) into one
  ESM file, `tools/vendor/eslint-plugin.mjs` (`PLUGIN_BUNDLE`), next to the CLI bundle. Its first
  line names the source package and `pnpm promote --check`; it loads no module at all (the plugin
  imports `eslint` only with `import type`, and its `package.json` is inlined).
- The bundle is an ESLint 10 flat-config plugin that loads from plain `.mjs` on Node >= 24 without
  type stripping and without the workspace: default export with `meta` (`name`, `version`),
  `rules` and `configs.node`, the preset that registers the bundle itself as `trellis`.
- It reports exactly what the source plugin reports: same exit code and, per message, the same
  position, severity, rule id, message id and text, on every fixture of
  `fixtures/eslint-plugin/node/`.
- The bundle lags the sources by design: a plugin change without a promote leaves the bundle as it
  was; `pnpm promote --check` names it (`tools/vendor/eslint-plugin.mjs differs …`). The gate
  config that loads the bundle (`eslint.config.ratchet.js`, #171) sees the promoted plugin, never
  the judged tree's `packages/`.

## How to get to it (user POV)

A gate config imports the bundle instead of the sources:

    import tseslint from "typescript-eslint";
    import trellis from "../../tools/vendor/eslint-plugin.mjs";

    export default [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      trellis.configs.node,
    ];

From the repo root,
`pnpm exec eslint --config fixtures/eslint-plugin-bundle/node-preset.config.mjs fixtures/eslint-plugin/node/timers.ts`
prints the same four `trellis/no-imperative-timers` errors as the source config of
`eslint-node-preset` and exits 1. In this repo the gate check `ratchet` loads the bundle through
`TRELLIS_ESLINT_PLUGIN` (#171).

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs eslint-plugin-bundle`. For every `.ts`
file in `fixtures/eslint-plugin/node/` (sorted) it runs the repo's ESLint
(`node_modules/eslint/bin/eslint.js --format json`) from the repo root twice: with
`fixtures/eslint-plugin/node-preset.config.mjs` (the sources, through type stripping) and with
`fixtures/eslint-plugin-bundle/node-preset.config.mjs` under `node --no-experimental-strip-types`.
It asserts the same exit code and the same messages (`line:column-endLine:endColumn`, severity,
rule id, message id, text), no message without a rule id, and that every rule of the bundle
reports on at least one fixture. Then it imports the bundle under `--no-experimental-strip-types`
and the sources with type stripping and asserts equal exports (`meta`, rule names, config names,
`configs.node` name, rules, `files`, `ignores`, and that it registers its own plugin as `trellis`).
A control case imports the sources under `--no-experimental-strip-types` and requires it to fail
(`ERR_UNKNOWN_FILE_EXTENSION`), so the flag is known to switch type stripping off. All failures
are listed together.

## Gotchas

- The driver compares the bundle with the sources of the same checkout, so it passes only when
  the bundle is current: drive it in a promote PR (the map covers the bundle, so map drift asks
  for it), not after a plugin change that is not promoted yet.
- Node 24 strips types by default; only `--no-experimental-strip-types` shows that the bundle
  needs none. A copy of the sources under `node_modules` would fail with
  `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` even with stripping on, which is why the gate
  loads the bundle.
- The bundle config still takes `typescript-eslint`'s parser from the consumer's `node_modules`:
  the bundle holds only the plugin, not ESLint or a parser.
