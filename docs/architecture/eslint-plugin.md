# Plugin bundle

- **Plugin bundle (#170).** The same `pnpm promote` bundles `packages/eslint-plugin` (entry
  `src/index.ts`, tsconfig `packages/eslint-plugin/tsconfig.json`; its `package.json` inlined
  through the JSON import) into `tools/vendor/eslint-plugin.mjs` (`PLUGIN_BUNDLE` in
  `tools/promote.mjs`), which loads no module at all: the plugin imports `eslint` only with
  `import type`. Why a bundle: the gate's ESLint runs (`lint`, `ratchet`) are phase `static`, and
  a static check may load the judge's code and the judged tree's protected config, never the
  judged tree's `packages/` (an agent path, so code no human reviewed). A gate config therefore
  imports the bundle under the protected `tools/`, never `packages/eslint-plugin/src`. It is
  plain `.mjs`, which ESLint 10 loads as a flat-config plugin on Node 24 without type stripping;
  the feature map `eslint-plugin-bundle` drives it and compares its exports and its messages with
  the sources' on every fixture of every preset the sources' `configs` name
  (`fixtures/eslint-plugin/<preset>/`, today `node/`, `react/`, `electron/`, `angular/`, `vue/`,
  `solid/` and `test/`, each with that preset's config; a preset without fixtures fails the drive).
  `eslint.config.ratchet.js` loads it through `ALETHA_ESLINT_PLUGIN` (#171, [The `node` preset](ratchet.md)) and applies
  the `node` preset's rules to source files and only the `test` preset's rules to vitest's test
  files (#380, [The `test` preset](ratchet.md)); `react`, `electron`, `angular`, `vue` and `solid`
  are proven on fixtures only. `eslint.config.js` (`lint`) does not load the plugin.
- **A new preset needs no promote ticket (#800, #825, #834).** The gate loads only `node` and
  `test` from the bundle, and `tools/package.mjs` builds the published package from the sources,
  so a preset added to the sources (`angular`, #800; `vue`, #825; `solid`, #834) leaves
  `tools/vendor/eslint-plugin.mjs`,
  `fixtures/eslint-plugin-bundle/` and the `PRESETS` list of
  `.agents/skills/verify-aletha/drivers/eslint-plugin-bundle.mjs` untouched. The next routine
  promote adds `fixtures/eslint-plugin-bundle/<preset>-preset.config.mjs` and the `PRESETS` entry,
  since the `eslint-plugin-bundle` drive requires both for every preset the sources export.
- **Published package (#652).** The plugin publishes as `eslint-plugin-aletha`, a package without a
  scope after ESLint's naming convention (the npm org `aletha` belongs to someone else, so
  `@aletha/eslint-plugin` cannot be published). `node tools/package.mjs --out <dir>` writes it
  into `<dir>/eslint-plugin-aletha/`: the same bundle promote builds (`PLUGIN_BUILD` of
  `tools/promote.mjs` through `buildBundle`) as `index.mjs`, with `eslint` `>=10` as its only peer
  ([release.md](release.md)). `aletha init` writes `import aletha from "eslint-plugin-aletha"` into
  the ratchet config it creates. The workspace package keeps its name `@aletha/eslint-plugin`, and
  this repo's own ESLint config keeps loading the vendored bundle.
