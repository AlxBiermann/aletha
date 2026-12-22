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
    same entry and tsconfig (`CLI_BUNDLE` of `tools/promote.mjs`). `@aletha/core`, the verifier
    packages (`@aletha/verify-<stack>`, whose references the generator gets), `commander` and
    `zod` are inlined, so the package has no dependencies; the bundle passes the same guard, which
    refuses a load of anything but a Node builtin and the one admitted import. Its second line,
    after the shebang, keeps promote's banner, which ends ``Verify: `pnpm promote --check`.``, on
    purpose: the published bin is the same bytes as a fresh promote of the same sources.
  - `tty-holder.mjs`, a copy of `packages/cli/src/verify/tty-holder.mjs`: the process that owns the
    terminal of an `aletha drive tty` session (#1230). It loads the project's `@xterm/headless`, which
    the bundle's guard forbids inside the bundle ([drive.md](drive.md), "Terminal").
  - `template/`, a copy of `packages/cli/src/verify-skill/template/` without dotfiles. The CLI
    reads its templates relative to its own module (`import.meta.dirname`): `verify new` reads
    `template/verify-app`, the generator install of `aletha init` reads
    `template/create-verification-skill`. Next to the bundle they resolve to this folder; the
    vendored bundle under `tools/vendor/` has none, which is why it cannot run `init` elsewhere.
  - `ast-grep/`, a copy of `packages/cli/src/rules/ast-grep/` (`sgconfig.yml`, `rules/<language>/`,
    `utils/`) without dotfiles; `packages/cli/src/rules/rule-tests/` stays out. `aletha rules`
    reads its rules from `join(import.meta.dirname, "ast-grep")` (`RULES_DIR` of
    `packages/cli/src/rules/run.ts`), next to the bundle; a build without the folder, as the
    vendored bundle, refuses with `rules: no rules at <dir>`. Without `--ast-grep` it runs the
    pinned `@ast-grep/cli` through `npx --prefix <that folder>`: npx only looks there for an
    installed bin and installs the release into its own cache (`_npx/` below the npm cache), so a
    read-only global install works.
  - `README.md`, `LICENSE` and `NOTICE` of the repo root, copied when the package is built, so the
    package's README is the root README of that commit: its Install section names
    `npx aletha init`, and Local usage the checkout for what is not released yet. Then a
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
  writes the same files, folders and links as the same commands run from the sources, and
  `aletha rules --ast-grep <the workspace's ast-grep>` in a copy of `fixtures/rules/python/`
  writes the same SARIF log as the sources' bin. A second
  test lists the tarball's files with `npm pack --dry-run` and holds them to the entries above.
  The plugin's tarball is installed the same way with `--legacy-peer-deps`, next to this repo's
  own `eslint` and `typescript-eslint` linked into the temp project (no download); ESLint there
  lints `fixtures/eslint-plugin/node/` with the `node` preset imported as
  `eslint-plugin-aletha` and reports the same messages, rule ids and positions as the sources.
- **How it is released (#653).** A tag `v<version>` pushed to GitHub runs
  `.github/workflows/release.yml`, and nothing else does (`on: push: tags: ["v*"]`). Its one job
  has `contents: read` and `id-token: write` and no other permission, and the repository holds no
  npm token: npm Trusted Publishing exchanges the job's OIDC token for the publish, which needs
  npm 11.5.1 or newer (the npm of Node 24 from `.nvmrc`). The job checks out the tagged commit with
  its history, installs with `pnpm install --frozen-lockfile --ignore-scripts` (no dependency
  cache), then:
  1. `node tools/ci/release-version.mjs` refuses (exit 1, `::error::release: …`) a tag that is not
     `v<major>.<minor>.<patch>`, a tag whose version differs from `packages/cli/package.json`'s
     (naming both), a commit that is not on `origin/main` (fetched first), and an npm older than
     11.5.1. Nothing is built then.
  2. `node tools/package.mjs --out dist/npm` builds both packages, and the pack tests
     (`pnpm exec vitest run --config vitest.config.ts tools/package.test.mjs`) run.
  3. `npm publish --provenance --access public` in `dist/npm/aletha`, then in
     `dist/npm/eslint-plugin-aletha`. The provenance statement links each version to the run
     and its commit. Should the second publish fail, the first stays published: fix the cause,
     bump the version and tag again (npm never accepts the same version twice).

  `tools/ci/release-workflow.test.mjs` holds the workflow file to these properties line by line
  and runs `release-version.mjs` in a scratch git repository with an `origin`. Every action is
  pinned to the commit `gate.yml` uses.

- **Owner steps for the first release** ([npm's trusted publishing](https://docs.npmjs.com/trusted-publishers)).
  1. On npmjs.com, for `aletha`: the package's Settings, section Trusted Publisher, under "Select
     your publisher" the GitHub Actions button, with organization or user `AlxBiermann`,
     repository `aletha`, workflow filename `release.yml`, environment name left empty, and under
     Allowed actions `npm publish` ticked. A configuration created after 2026-09-03 allows only
     `npm stage publish` unless that box is ticked, and the workflow runs `npm publish`.
  2. The same for `eslint-plugin-aletha`, `npm publish` ticked again.
  3. Within 2 days of step 1: npm lets a new trusted publisher configuration expire when its first
     successful publish does not come within 2 days (then delete it and create it again). On an
     up-to-date `main` whose `packages/cli/package.json` says `0.1.0`:

     ```sh
     git tag v0.1.0 && git push origin v0.1.0
     ```

  The run's log names both published versions; `npm view aletha version` prints `0.1.0` after it.

- **The tag push and the pre-push hook (#669, #717).** `.githooks/pre-push` runs no gate for a
  pushed ref under `refs/tags/` whose commit (an annotated tag peeled to it) is an ancestor of the
  destination's `main`: that commit was judged by CI on `main`, so the tag publishes nothing new,
  and `git push origin v0.1.0` needs no `--no-verify`. The hook asks the destination itself, once
  per push that carries a tag: `git ls-remote --upload-pack=git-upload-pack "$2" refs/heads/main`,
  `$2` being where git pushes (a `pushurl`, a `pushInsteadOf` or a bare URL included), with the
  push's own credentials. The local `refs/remotes/origin/main` plays no part, so moving it by hand
  skips nothing. A `$2` that ls-remote would resolve elsewhere is not asked: one that
  `url.*.insteadOf` rewrites or a remote of that name aliases (`git ls-remote --get-url "$2"`
  differs from it), or one any `remote."$2".*` key configures (`url`, `uploadpack`, `vcs`, ...),
  from repository, user or environment config. Then, and when `ls-remote` fails (offline), the
  destination has no `main`, or its `main` is a commit not in the local object store (fetch, then
  push again), the hook runs the whole gate. A tag on any other commit and every branch push still
  run the gate, and a tag on `main` pushed next to one of them runs the gate with it, once. A push
  to `main` is still refused. `tools/hooks/pre-push.test.mjs` runs the hook with a local bare
  repository as the destination.

- **What it does not change.** This repo's gate keeps loading `tools/vendor/`; nothing in the
  gate or CI installs the package.
