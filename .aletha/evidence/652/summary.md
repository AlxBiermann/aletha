## Summary

The ESLint plugin can now be published as `eslint-plugin-aletha`, because the npm org `aletha` is taken and `@aletha/eslint-plugin` cannot be published. `node tools/package.mjs --out <dir>` now also writes `<dir>/eslint-plugin-aletha/`: the same plugin bundle `pnpm promote` builds, as `index.mjs`, with `README.md`, `LICENSE`, `NOTICE` and a `package.json` that names `eslint >=10` as its only peer. `aletha init` now writes `import aletha from "eslint-plugin-aletha"` into the ratchet config, and its install hint names that package. Nothing is published; #653 does that.

## Changes

- `tools/package.mjs` writes a second package, `eslint-plugin-aletha` (the CLI's version, `type: "module"`, `exports: "./index.mjs"`, `peerDependencies` `eslint >=10`, `engines.node >=24`, license, repository, and a `files` list naming exactly its entries). An existing folder of either package is refused, and a failed build writes neither.
- `tools/promote.mjs` exports the plugin build as `PLUGIN_BUILD`, the same way #651 exported `CLI_BUNDLE`. The bytes don't change: a fresh build with it matches `tools/vendor/eslint-plugin.mjs` exactly.
- `tools/package.test.mjs` packs the plugin and checks its tarball's files and manifest. It then installs the tarball offline next to this repo's own `eslint`, linked in. ESLint there lints `fixtures/eslint-plugin/node/` with the `node` preset and must report the same messages, rule ids and positions as the sources.
- `aletha init` imports the plugin as `eslint-plugin-aletha` (`PLUGIN` in `packages/cli/src/init/setup/plan.ts`). A new test checks that no file `init` writes, and none of its output, names `@aletha/eslint-plugin`.
- The init driver checks the ratchet config's import line, and the feature map `init` describes it.
- Docs: `release.md` describes the plugin package, `eslint-plugin.md` the published name, and `init.md` and `init-gate.md` the new import.

## After merge

- Try the packages locally: `node tools/package.mjs --out /tmp/aletha-pkg && npm pack /tmp/aletha-pkg/eslint-plugin-aletha --pack-destination /tmp/aletha-pkg`.
- Publishing both packages stays with #653; nothing needs to be published now.

## Risks and deviations

- `tools/promote.mjs` is outside the ticket's Scope. The plugin package can only reuse promote's build by exporting it there (`PLUGIN_BUILD`), so this file could not be left out. No bundle byte changes.
- The plugin bundle inlines the workspace manifest, so the published plugin's `meta` says `@aletha/eslint-plugin` `0.0.0`, the same as the vendored bundle. ESLint does not use `meta.name` to resolve the plugin.
- `tools/vendor/aletha.mjs` is not re-promoted, so the vendored CLI still writes `@aletha/eslint-plugin` until the next promote. It was already behind the sources on `main` (#651).
- The workspace package keeps its name `@aletha/eslint-plugin`, and this repo's own ESLint config still loads the vendored bundle.
- `tools/` is protected, so this PR waits for a human merge.

## Untested until merge

- `npm publish` of `eslint-plugin-aletha` and installing it from the registry, where npm resolves the peer `eslint` itself (#653).
