## Summary

The ESLint plugin can now be published as `eslint-plugin-aletha`, because the npm org `aletha` is taken and `@aletha/eslint-plugin` cannot be published. `node tools/package.mjs --out <dir>` now also writes `<dir>/eslint-plugin-aletha/`: the same plugin bundle `pnpm promote` builds, as `index.mjs`, with `README.md`, `LICENSE`, `NOTICE` and a `package.json` that names `eslint >=10` as its only peer. `aletha init` now writes `import aletha from "eslint-plugin-aletha"` into the ratchet config, and its install hint names that package. Nothing is published; #653 does that.

## Changes

- `tools/package.mjs` writes a second package, `eslint-plugin-aletha` (the CLI's version, `type: "module"`, `exports: "./index.mjs"`, `peerDependencies` `eslint >=10`, `engines.node >=24`, license, repository, and a `files` list naming exactly its entries). An existing folder of either package is refused, and so is a plugin workspace version other than the CLI's; a failed build writes neither.
- The plugin's `meta` is now `{ name: "eslint-plugin-aletha", version: "0.1.0" }`: a name constant in `packages/eslint-plugin/src/index.ts`, and `packages/eslint-plugin/package.json` bumped to the CLI's `0.1.0`. ESLint 10 keys its `--cache` on `meta.name@meta.version`, so an upgrade of the plugin now invalidates a user's cache instead of leaving old results in it. The test imports the built `index.mjs` and checks its `meta` against the published manifest.
- `tools/promote.mjs` exports the plugin build as `PLUGIN_BUILD`, the same way #651 exported `CLI_BUNDLE`.
- `tools/package.test.mjs` packs the plugin and checks its tarball's files and manifest. It then installs the tarball offline next to this repo's own `eslint`, linked in. ESLint there lints `fixtures/eslint-plugin/node/` with the `node` preset and must report the same messages, rule ids and positions as the sources.
- `aletha init` imports the plugin as `eslint-plugin-aletha` (`PLUGIN` in `packages/cli/src/init/setup/plan.ts`). A new test checks that no file `init` writes, and none of its output, names `@aletha/eslint-plugin`.
- The init driver checks the ratchet config's import line, and the feature map `init` describes it.
- Docs: `release.md` describes the plugin package, `eslint-plugin.md` the published name, and `init.md` and `init-gate.md` the new import. `README.md`, which npm shows for both packages, names `eslint-plugin-aletha` as the npm package.

## After merge

- Try the packages locally: `node tools/package.mjs --out /tmp/aletha-pkg && npm pack /tmp/aletha-pkg/eslint-plugin-aletha --pack-destination /tmp/aletha-pkg`.
- Publishing both packages stays with #653; nothing needs to be published now.

## Risks and deviations

- Outside the ticket's Scope:
  - `tools/promote.mjs`: exporting `PLUGIN_BUILD` is the only way to reuse promote's build. The export itself changes no bundle byte.
  - `packages/eslint-plugin/src/index.ts`, `packages/eslint-plugin/src/plugin.test.ts` and `packages/eslint-plugin/package.json`: the plugin's `meta`, at review request.
  - `README.md`: it becomes the npm readme of both packages.
  - The feature maps `eslint-node-preset` (it covers the changed plugin files) and `eslint-test-preset` (its consumer example now imports `eslint-plugin-aletha`). Both drives pass.
- `tools/vendor/eslint-plugin.mjs` is not re-promoted (#655 promotes). Until then it still reports `meta` `@aletha/eslint-plugin` `0.0.0`. `pnpm promote --check` names both vendored bundles, and the drive `eslint-plugin-bundle` fails on `exports` (only `meta` differs; every fixture's messages are identical), as its map says a bundle that lags the sources does. The driver was left as it is, so the comparison stays strict.
- `tools/vendor/aletha.mjs` is not re-promoted either, so the vendored CLI still writes `@aletha/eslint-plugin` until the next promote. It was already behind the sources on `main` (#651).
- The workspace package keeps its name `@aletha/eslint-plugin`, and this repo's own ESLint config still loads the vendored bundle.
- `tools/` is protected, so this PR waits for a human merge.

## Untested until merge

- `npm publish` of `eslint-plugin-aletha` and installing it from the registry, where npm resolves the peer `eslint` itself (#653).
