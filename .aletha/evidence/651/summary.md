## Summary

The owner asked for a publishable npm package `aletha`. `node tools/package.mjs --out <dir>` now
writes it into `<dir>/aletha/`: the CLI bundle (built exactly as `pnpm promote` builds
`tools/vendor/aletha.mjs`, no dependencies), the `template/` folders `verify new` and `init` read,
`README.md`, `LICENSE`, `NOTICE` and a `package.json` for Node 24+. A test installs the packed
tarball offline and checks that it writes the same files as the sources. Nothing is published; the
release ticket #653 does that from `v0.1.0`.

## Changes

- New `tools/package.mjs`: writes the package `aletha` (version 0.1.0, `bin` `aletha.mjs`, `engines.node` `>=24`, `files` naming exactly its entries); refuses an existing output folder and writes nothing on a failed build.
- The package's bundle goes through the same build and guard as `pnpm promote` (`CLI_BUNDLE`, now exported from `tools/promote.mjs`), so a bundle loading anything but a Node builtin is refused.
- New `tools/package.test.mjs`: packs with `npm pack`, installs with `npm install --offline`, runs `aletha --version`, `verify new` and `init`, and compares the written files with a run from the sources.
- `packages/cli/package.json` version is `0.1.0`.
- `tools/gate/checks/dead-code.json` lists `tools/package.mjs` as a script.
- Docs: new `docs/architecture/release.md` with its index line; `README.md` says the package is prepared but not published until #653; `docs/prd.md` says Node 24+ for the CLI.

## After merge

- Try the package locally: `node tools/package.mjs --out /tmp/aletha-pkg && npm pack /tmp/aletha-pkg/aletha --pack-destination /tmp/aletha-pkg`.
- Publishing stays with #653; no `npm publish` is needed now.

## Risks and deviations

- `tools/vendor/aletha.mjs` is not re-promoted. It already lagged the sources on `main` before this branch (`pnpm promote --check` red since #645/#647 changed `packages/cli` without a promote); the version bump to 0.1.0 adds to that lag. A separate promote PR picks it up. Exporting `CLI_BUNDLE` itself changes no bundle byte: a fresh build with the old and the new `tools/promote.mjs` has the same sha256.
- Until that promote, the vendored CLI the gate runs still prints `0.0.0` for `--version`.
- `tools/` is protected, so this PR waits for a human merge.

## Untested until merge

- `npm publish` of the package and its install from the registry (#653).
