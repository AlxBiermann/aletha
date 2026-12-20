---
covers:
  - "tools/vendor/eslint-plugin.mjs"
  - "fixtures/eslint-plugin-bundle/**"
last_verified: 2026-12-19
status: verified
---

# eslint-plugin-bundle

## Sub-features

- `pnpm promote` (`tools/promote.mjs`) bundles `@aletha/eslint-plugin`
  (`packages/eslint-plugin/src/index.ts`, tsconfig `packages/eslint-plugin/tsconfig.json`) into one
  ESM file, `tools/vendor/eslint-plugin.mjs` (`PLUGIN_BUNDLE`), next to the CLI bundle. Its first
  line names the source package and `pnpm promote --check`; it loads no module at all (the plugin
  imports `eslint` only with `import type`, and its `package.json` is inlined).
- The bundle is an ESLint 10 flat-config plugin that loads from plain `.mjs` on Node >= 24 without
  type stripping and without the workspace: default export with `meta` (`name`, `version`),
  `rules` and `configs` with the presets `node`, `react`, `electron`, `angular`, `vue`, `solid` and `test`,
  each of which registers the bundle itself as `aletha`.
- It reports exactly what the source plugin reports: same exit code and, per message, the same
  position, severity, rule id, message id and text, on every fixture of every preset
  (`fixtures/eslint-plugin/<preset>/`), each linted with that preset's config.
- Every preset the sources export needs its fixture folder and both configs (sources and bundle);
  within a preset's folder each of its rules reports at least once, and its `clean.*` fixture
  (directly in the folder, where no config entry switches a rule off) lints clean.
- The bundle lags the sources by design: a plugin change without a promote leaves the bundle as it
  was; `pnpm promote --check` names it (`tools/vendor/eslint-plugin.mjs differs …`). The gate
  config that loads the bundle (`eslint.config.ratchet.js`, #171) sees the promoted plugin, never
  the judged tree's `packages/`.

## How to get to it (user POV)

A gate config imports the bundle instead of the sources:

    import tseslint from "typescript-eslint";
    import aletha from "../../tools/vendor/eslint-plugin.mjs";

    export default [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      aletha.configs.node,
    ];

From the repo root,
`pnpm exec eslint --config fixtures/eslint-plugin-bundle/node-preset.config.mjs fixtures/eslint-plugin/node/timers.ts`
prints the same four `aletha/no-imperative-timers` errors as the source config of
`eslint-node-preset` and exits 1;
`pnpm exec eslint --config fixtures/eslint-plugin-bundle/react-preset.config.mjs fixtures/eslint-plugin/react/effects.tsx`,
`pnpm exec eslint --config fixtures/eslint-plugin-bundle/electron-preset.config.mjs fixtures/eslint-plugin/electron/main.ts`,
`pnpm exec eslint --config fixtures/eslint-plugin-bundle/angular-preset.config.mjs fixtures/eslint-plugin/angular/subscriptions.ts`,
`pnpm exec eslint --config fixtures/eslint-plugin-bundle/angular-preset.config.mjs fixtures/eslint-plugin/angular/derived.ts`,
`pnpm exec eslint --config fixtures/eslint-plugin-bundle/vue-preset.config.mjs fixtures/eslint-plugin/vue/watchers.js`,
`pnpm exec eslint --config fixtures/eslint-plugin-bundle/solid-preset.config.mjs fixtures/eslint-plugin/solid/effects.jsx`
and
`pnpm exec eslint --config fixtures/eslint-plugin-bundle/test-preset.config.mjs fixtures/eslint-plugin/test/workarounds.ts`
do the same for `aletha/no-use-effect`, `aletha/no-unsafe-web-preferences`,
`aletha/no-unmanaged-subscribe` (four errors), `aletha/no-derived-state-effect` (two errors),
`aletha/no-derived-watch` (four errors), `aletha/no-derived-create-effect` (four errors) and
`aletha/no-flake-workarounds` (the last one: five errors, plus one `aletha/no-imperative-timers`).
In this repo the gate check `ratchet` loads the bundle through `ALETHA_ESLINT_PLUGIN` (#171) and
applies the `node` preset's rules to source files and only the `test` preset's rules to vitest's
test files (#380); `react`, `electron`, `angular`, `vue` and `solid` are proven on fixtures only.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs eslint-plugin-bundle`. First it imports
the bundle under `--no-experimental-strip-types` and the sources with type stripping and asserts
equal exports (`meta`, rule names, and per entry of `configs` its sorted keys, name, rules,
`files`, `ignores` and whether it registers its own plugin as `aletha`), and that every preset of
the bundle registers itself. A control case imports the sources under `--no-experimental-strip-types` and
requires it to fail (`ERR_UNKNOWN_FILE_EXTENSION`), so the flag is known to switch type stripping
off. Then, for every preset the sources' `configs` name (not a list in the driver), it requires
`fixtures/eslint-plugin/<preset>/`, `fixtures/eslint-plugin/<preset>-preset.config.mjs` and
`fixtures/eslint-plugin-bundle/<preset>-preset.config.mjs` (`configs.<preset>: no fixtures/…`
otherwise), and runs the repo's ESLint (`node_modules/eslint/bin/eslint.js --format json`) from
the repo root on every JS and TS file of the folder, recursively and sorted, twice: with the
source config (type stripping) and with the bundle config under `node --no-experimental-strip-types`.
It asserts the same exit code and the same messages (`line:column-endLine:endColumn`, severity,
rule id, message id, text), no message without a rule id, that each rule of the preset reports on
one of its fixtures, that the preset's `clean.*` fixture exists and lints clean (exit 0, no
message), and that every rule of the plugin reports somewhere. All failures are listed together;
the last line counts the fixtures.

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
- A new preset fails the drive until it has a fixture folder with a `clean.*` fixture and a bundle
  config here: the preset list comes from the sources' `configs`, so it cannot be left out by
  omission. Doctor checks only the presets in the driver's `PRESETS` list: extend it with the
  preset.
