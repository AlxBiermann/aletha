# Release: the npm packages `aletha` and `eslint-plugin-aletha`

- **What it is.** The CLI publishes as `aletha`, a package without a scope (the npm org `aletha`
  belongs to someone else; the owner reserved `aletha` and `eslint-plugin-aletha` with
  placeholders). The first real version is `0.1.0`, the version of `packages/cli/package.json`.
  It needs Node 24 or newer (`engines.node` `>=24`), as the repo does.
- **How it is built.** `node tools/package.mjs --out <dir>` writes the package into
  `<dir>/aletha/` and the plugin package into `<dir>/eslint-plugin-aletha/`, both ready for
  `npm pack` or `npm publish`. An existing folder of either is refused, never overwritten, and a
  failed build writes nothing. The CLI package holds:
  - `aletha.mjs`, the bin: the CLI bundle built as `pnpm promote` builds
    `tools/vendor/aletha.mjs` ([promote.md](promote.md)), through the same `buildBundle` with the
    same entry and tsconfig (`CLI_BUNDLE` of `tools/promote.mjs`). `@aletha/core`, `commander` and
    `zod` are inlined, so the package has no dependencies; the bundle passes the same guard, which
    refuses a load of anything but a Node builtin and the one admitted import. Its second line,
    after the shebang, keeps promote's banner, which ends ``Verify: `pnpm promote --check`.``, on
    purpose: the published bin is the same bytes as a fresh promote of the same sources.
  - `template/`, a copy of `packages/cli/src/verify-skill/template/` without dotfiles. The CLI
    reads its templates relative to its own module (`import.meta.dirname`): `verify new` reads
    `template/verify-app`, the generator install of `aletha init` reads
    `template/create-verification-skill`. Next to the bundle they resolve to this folder; the
    vendored bundle under `tools/vendor/` has none, which is why it cannot run `init` elsewhere.
  - `README.md`, `LICENSE` and `NOTICE` of the repo root, copied when the package is built, so the
    package's README is the root README of that commit. Its status and Local usage sections still
    say the package is not published; #653 must change them before publishing. Then a
    `package.json` with `name`,
    `version`, `bin`, `type: "module"`, `engines`, `license: "Apache-2.0"`, `repository`,
    `homepage` and a `files` list naming exactly these entries (npm packs `package.json` itself).
- **The plugin package (#652).** `eslint-plugin-aletha` follows ESLint's naming convention for a
  package without a scope. It holds `index.mjs`, the plugin bundle built as `pnpm promote` builds
  its vendored counterpart ([eslint-plugin.md](eslint-plugin.md)), through the same `buildBundle`
  with the same entry and tsconfig (`PLUGIN_BUILD` of `tools/promote.mjs`), so it loads no module
  at all; the same `README.md`, `LICENSE` and `NOTICE`; and a `package.json` with `name`, the
  CLI's `version`, `type: "module"`, `exports: "./index.mjs"`, `peerDependencies`
  `{ "eslint": ">=10" }`, `engines`, `license`, `repository`, `homepage` and a `files` list naming
  exactly these entries. The plugin's `meta` is `name: "eslint-plugin-aletha"` (a constant in
  `packages/eslint-plugin/src/index.ts`) and the `version` of `packages/eslint-plugin/package.json`,
  inlined by the bundle. ESLint 10 puts `meta.name@meta.version` into its `--cache` key, so that
  version must be the CLI's: `tools/package.mjs` refuses to build when the two differ, and the test
  imports the built `index.mjs` and holds its `meta` to the published name and version.
- **How it is tested.** `tools/package.test.mjs` packs the package with `npm pack`, installs the
  tarball with `npm install --offline` into an empty temp project (an npm cache of its own, no
  network: the tarball has no dependency to fetch), and runs the installed `aletha`:
  `--version` prints the version, and `verify new` followed by `init` in a fresh git repository
  writes the same files, folders and links as the same commands run from the sources. A second
  test lists the tarball's files with `npm pack --dry-run` and holds them to the entries above.
  The plugin's tarball is installed the same way with `--legacy-peer-deps`, next to this repo's
  own `eslint` and `typescript-eslint` linked into the temp project (no download); ESLint there
  lints `fixtures/eslint-plugin/node/` with the `node` preset imported as
  `eslint-plugin-aletha` and reports the same messages, rule ids and positions as the sources.
- **What it does not change.** This repo's gate keeps loading `tools/vendor/`; nothing in the
  gate or CI installs the package. Publishing, the tag `v0.1.0` and the workflow that runs
  `npm publish` are the release ticket's job (#653).
