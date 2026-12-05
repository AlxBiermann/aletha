# Release: the npm package `aletha`

- **What it is.** The CLI publishes as `aletha`, a package without a scope (the npm org `aletha`
  belongs to someone else; the owner reserved `aletha` and `eslint-plugin-aletha` with
  placeholders). The first real version is `0.1.0`, the version of `packages/cli/package.json`.
  It needs Node 24 or newer (`engines.node` `>=24`), as the repo does.
- **How it is built.** `node tools/package.mjs --out <dir>` writes the package into
  `<dir>/aletha/`, ready for `npm pack` or `npm publish`. An existing `<dir>/aletha/` is refused,
  never overwritten, and a failed build writes nothing. The package holds:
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
- **How it is tested.** `tools/package.test.mjs` packs the package with `npm pack`, installs the
  tarball with `npm install --offline` into an empty temp project (an npm cache of its own, no
  network: the tarball has no dependency to fetch), and runs the installed `aletha`:
  `--version` prints the version, and `verify new` followed by `init` in a fresh git repository
  writes the same files, folders and links as the same commands run from the sources. A second
  test lists the tarball's files with `npm pack --dry-run` and holds them to the entries above.
- **What it does not change.** This repo's gate keeps loading `tools/vendor/`; nothing in the
  gate or CI installs the package. Publishing, the tag `v0.1.0` and the workflow that runs
  `npm publish` are the release ticket's job (#653).
