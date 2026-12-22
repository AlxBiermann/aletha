---
covers:
  - "packages/core/src/init-detect*"
  - "packages/core/src/build-tool-rows*"
  - "packages/cli/src/init/index.ts"
  - "packages/cli/src/init/detect*"
  - "fixtures/init/detect/**"
last_verified: 2026-12-22
status: verified
---

# init detect

## Sub-features

- Names what `aletha init` starts from, six lines in a fixed order, each value followed in brackets
  by the fact it rests on: `stack`, `package manager`, `typescript`, `build tools`, `harness`, `ci`.
  A value without a fact is bare: `typescript: no`, `build tools: none`, `harness: none`,
  `ci: none`. Exit 0. It writes nothing.
- `aletha init` and `aletha init --local` (map `init-local`) print the same six lines first.
- `stack`, rows checked in order: `electron` (a dependency `electron`), `next` (a dependency
  `next`), `angular` (a dependency `@angular/core`), `nuxt` (a dependency `nuxt`), `vue` (a
  dependency `vue`), `solid` (a dependency `solid-js`), `vite-react` (dependencies `vite` and
  `react`), else `node`, whose fact names every row:
  `no dependency electron, next, @angular/core, nuxt, vue, solid-js, or vite with react`.
  `dependencies` and `devDependencies` count, no other list. All matches appear once in row
  order, then their facts in the same order. The first is primary for a fixture or verifier.
  `aletha init` uses every match for presets (`init` map); `angular` adds the Angular preset
  and template checks. `nuxt` and `vue` share one Vue preset and enable `.vue` components.
- `package manager`: the `packageManager` field of `package.json` decides (`pnpm@11.25.0` gives
  `pnpm`), also over lockfiles; without the field the root's lockfile (`pnpm-lock.yaml`;
  `package-lock.json` or `npm-shrinkwrap.json`; `yarn.lock`; `bun.lock` or `bun.lockb`); without
  both `npm`, which says so.
- `typescript`: `yes` for a dependency `typescript` or a root `tsconfig.json`.
- `build tools`: every build tool the root's entry names show, by name, then the file found for
  each in the same order (`build tools: gradle, maven (build.gradle.kts, pom.xml)`). Rows of
  `BUILD_TOOLS`, checked in order: `maven` (`pom.xml`), `gradle` (`build.gradle`,
  `build.gradle.kts`, `settings.gradle`, `settings.gradle.kts`, the first found being the fact),
  `cargo` (`Cargo.toml`), `uv` (`uv.lock` next to `pyproject.toml`), `poetry` (`poetry.lock` next to
  `pyproject.toml`), else `pip` (`pyproject.toml`, or `requirements.txt` without one), `composer`
  (`composer.json`), `go` (`go.mod`, `go.work`). Only names count; no file is opened. Names match
  exactly, case included.
- Each detected build tool carries its default row of the first `.aletha/gate.json` (`check`, by
  `buildToolRow` in `build-tool-rows.ts`), chosen from the root's entries: `maven-verify`
  (`./mvnw -B verify` with `mvnw` at the root, else `mvn -B verify`), `gradle-check`
  (`./gradlew check` with `gradlew`, else `gradle check`), `cargo-test` (`cargo test --locked`
  with `Cargo.lock`, else `cargo test`), `pytest` (`uv run pytest`, `poetry run pytest`,
  `python -m pytest`), `phpunit` (`vendor/bin/phpunit`), `go-test` (`go test ./...`). Rival
  lockfiles next to one manifest mark both tools `rival`, which leaves the row to write undecided,
  and a root with `package.json` carries the line naming them (`rivalLockfiles`). `init detect`
  prints neither; `aletha init` writes the other rows and prints the line as a next step with both
  candidate rows (feature `init`).
- A root without `package.json` that shows a build tool prints `stack: none (no package.json)`,
  `package manager: none (no package.json)` and `typescript: no`: no guessed `npm`. A root with
  `package.json` and a build manifest shows its JavaScript values as without it, and the build
  tools.
- `harness`: every harness the root shows, by name: `claude` (`.claude` or `CLAUDE.md`), `codex`
  (`.codex`), `cursor` (`.cursor` or `.cursorrules`), `omp` (`.omp`), then the entry found for each
  in the same order. Names match exactly, case included.
- `ci`: `github-actions` with the first `.yml` or `.yaml` file of `.github/workflows/` by name, else
  `gitlab-ci` for a root `.gitlab-ci.yml` (named only: the PRD puts GitLab after GA), else `none`.
- Refusals, one line `init detect:` each naming its fix, exit 1: neither `package.json` nor a
  build manifest at the root (the line names every manifest init knows); on a root without
  `package.json`, `uv.lock` and `poetry.lock` next to one `pyproject.toml` (it names both files
  with their tools: delete the stale one; with `package.json` both are listed); a `package.json`
  that is a symlink or a folder, is not JSON, is no JSON object, or holds
  `dependencies` or `devDependencies` that are no object; a `packageManager` that is no string of
  printable ASCII characters without spaces (the value is not printed); lockfiles of two or more
  managers without the field (it names each file with its manager, and the field); a
  `packageManager` value of a manager other than pnpm, npm, yarn and bun; a `.yml` or `.yaml`
  workflow file whose name holds a control character, a format character (a bidi override, a
  zero-width character) or a line break (shown as `\u{…}`); a folder or file the file system does
  not let it read (the path and the error code); a `--root` that is missing, is not a folder or
  cannot be inspected (`<root> is no folder`, with the path as typed).
- No control or format character of a repository reaches the terminal, and nothing it holds adds a
  line: a fact is a fixed name, the checked `packageManager` value or a checked workflow file name.
- Only the root counts: a monorepo root is read as its own manifest says, and its workspace packages
  are not looked at.
- It lists the root and `.github/workflows` and reads `package.json`, nothing else. No symlink below
  the root is followed: a link in place of `.github` or `workflows` shows no CI, and only regular
  files count as workflow files. The root itself may be a link to a folder.

## How to get to it (user POV)

In the repository's root run `aletha init detect`, or from elsewhere
`aletha init detect --root path/to/repo`. During development the command is
`node packages/cli/src/bin.ts init detect`. A user sees the six lines, or one `init detect:` line
per problem.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs init-detect`. It copies each reference
fixture under `fixtures/reference/` without its install and build output (`node_modules`, `dist`,
`.next`) and asserts the exact six lines, the package manager line built from the fixture's own
`packageManager` field. For `fixtures/reference/solid/` the first line must be
`stack: solid (dependency solid-js)`, for `fixtures/reference/vue/` it must be
`stack: vue (dependency vue)`. For `fixtures/reference/angular/` the first line must be
`stack: angular (dependency @angular/core)` and the third `typescript: yes (dependency typescript)`;
the other reference fixtures report `typescript: no`.
It runs `init --help` and asserts the `--cli` default on a
root without `package.json`, `npx --yes aletha@<version>` with the version of
`packages/cli/package.json`. In a copy of `fixtures/init/detect/harnesses/` it asserts the four
harnesses, the workflow file and `npm (package-lock.json)`, and that the run left every path and
every file's content as it was; then it adds a workflow file whose name holds a line break and a
forged line, and asserts the refusal with the name escaped. In a copy of
`fixtures/init/detect/two-lockfiles/` it asserts the refusal, then writes a `packageManager` field
for yarn and a `typescript` dependency and asserts the accepted output, then a field naming `deno`
and a field holding a line break and an escape sequence, and asserts both refusals. In a copy of
`fixtures/init/detect/angular/` it asserts `stack: angular (dependency @angular/core)`, then
`angular, vite-react` with `vite` and `react` added and `electron, angular, vite-react` once
`electron` is added too. In `nuxt/` it asserts `stack: nuxt, vue (dependency nuxt, dependency vue)`;
in `vue/` `stack: vue (dependency vue)`, still with `vite` added, then `electron, vue` with
`electron` too; in `solid/` the same for `solid` and `electron, solid`.
In a copy of
`fixtures/init/detect/cargo/` it asserts `none (no package.json)` and `cargo (Cargo.toml)`, that the
run left every file as it was, then adds `go.mod` and `build.gradle.kts` and asserts the three tools
by name; in `mixed/` npm and `maven (pom.xml)` together, then with `pyproject.toml`, `uv.lock` and
`poetry.lock` added all three tools, no refusal; in `two-python-locks/` the refusal, then after
deleting `poetry.lock` `uv (uv.lock)`; in `no-manifest/` the refusal naming the manifests. Last, in
an empty temp folder: a `--root` that does not exist, and a `package.json` that is a symlink to a
manifest.

## Gotchas

- `packages/cli/src/init/index.ts` also registers `aletha update` and `aletha update --check`
  (feature map `update`), which read the detection fresh through `readRepoFacts` and
  `detectRepo` on every run, and the `--local` options of `init` (feature map `init-local`),
  whose default harnesses come from the user-level folders, not from this detection's `harness:`
  line.
- The reference fixtures carry a `pnpm-workspace.yaml` and no workspace packages; detection reads
  neither that file nor a `workspaces` key, so a real monorepo root with its framework in a
  workspace package prints `stack: node`.
- `yarn` in the table `PACKAGE_MANAGERS` (`packages/core/src/init-detect.ts`) is Yarn 2 and later
  (`yarn install --immutable --mode=skip-build`); Yarn 1 does not know these flags. The detection
  keeps the field's version (`packageManager.version`) so a later planner can tell; `yarn.lock`
  alone does not tell the two apart.
- The harness names are those of `aletha hook stop --harness` (`packages/cli/src/hook/codecs.ts`).
  Core cannot import `cli`, so they are written twice; `packages/cli/src/init/detect.test.ts` fails
  when the names found in the `harnesses` fixture differ from the choices of `--harness`.
- The unreadable-folder case (`chmod 000` on `.github/workflows`) is a test in
  `packages/cli/src/init/detect.test.ts`, skipped for uid 0, which may read everything; the driver
  does not repeat it.
- The fixtures under `fixtures/init/detect/` hold no protected name: the `CLAUDE.md`,
  `pnpm-lock.yaml` and `tsconfig.json` cases are in `packages/core/src/init-detect.test.ts` with
  inline data, and the symlink cases in `packages/cli/src/init/detect.test.ts` in temp folders.
- A fact names one entry per value: with `.claude` and `CLAUDE.md` both there, the line shows
  `.claude`, the first of the row.
- `aletha init` without a subcommand is the setup itself (feature `init`, #468); it prints these
  six lines first and writes files; on a root without `package.json` it writes the running CLI's
  npm release `npx --yes aletha@<version>` unless `--cli` names another line (its `--cli` help
  says so). `init detect` stays the command that writes nothing, and its refusals keep the prefix
  `init detect:` where the setup prints `init:`. On a folder with no manifest at all both print
  the same line, naming every manifest `init detect` knows.
- Build tools are found by the names of the root's entries, whatever their kind: a folder named
  `go.mod` or `pom.xml` counts as that manifest, as a harness folder does.
