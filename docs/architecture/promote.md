# Stage 1 and promote

- **Stage 1.** `pnpm promote` (`tools/promote.mjs`) bundles `packages/cli` (entry `src/bin.ts`;
  `@trellis/core`, `commander` and `zod` inlined; the version from `packages/cli/package.json`
  through a JSON import) into one ESM file, `tools/vendor/trellis.mjs`, that loads only Node
  builtins. The bundler is rolldown, a root devDependency pinned to the exact version vite already
  pulls in (so the lockfile gains no package and no install script), run through its binary with
  every option on the command line: no bundler config file is read, and the tsconfig is named
  (`packages/cli/tsconfig.json`, which extends `tsconfig.base.json`; both protected) instead of
  discovered. Gate checks backed by the product call only the bundle of the checkout that holds the
  running `tools/gate/run.mjs`: never the `packages/` sources of the tree under test, never the
  judged tree's bundle; the runner is `tools/lib/bundle.mjs`. Today these are `feature-map`
  (`trellis map lint`) and `map-drift` (`trellis map drift --base refs/remotes/origin/main`), in
  `tools/gate/checks/feature-map.mjs`, and `ratchet` ([Ratchet](ratchet.md)). The first two are phase `static`:
  the only code that runs is the judge's bundle and `git`, with the judged tree as working
  directory, reading its map files and history as data; they need nothing from its
  `node_modules`. A check passes only on exit 0 with the bundle's result line naming at least one
  map file (`map lint ok: <n> file(s)`, `map drift ok: <n> map file(s), …`).
  - In CI they run in the job `gate`, inside
    `node base/tools/gate/run.mjs --phase static --root pr`: the bundle from `base/tools/vendor/`
    (the default branch's tip), working directory `pr/`. `gate-exec` does not run them.
  - `map drift` needs history and a base ref: `pr/` is checked out with `fetch-depth: 0`, which
    also creates `refs/remotes/origin/main` at the default branch's tip. The drift is
    `git diff refs/remotes/origin/main...HEAD`: from the merge base, so a PR behind `main` is not
    blamed for `main`'s changes, and spelled as a full ref, so a tag named `origin/main` cannot
    stand in for the branch. A missing base ref is red, never a skip. Locally the base is
    `origin/main` as of the last `git fetch`; committed changes count, uncommitted ones do not.
- **Promote.** The bundles live under the protected `tools/`, so a promote PR always waits for a
  human merge. An agent can change the product, but not the gate that judges its own PR. By design
  the bundles on `main` can lag the sources: a change to `packages/` without a promote leaves the
  gate on the promoted version, and no check forces a CLI or plugin change to re-promote;
  `pnpm promote --check` names each bundle that lags. A fix to a command or rule the gate uses
  takes effect when its promote PR merges. `pnpm promote` always writes both bundles, so a promote
  for one brings every change to the other since the last promote too; the promote PR's summary
  names those changes and the tickets they come from.
- **Reproducible bundle.** Same sources and lockfile give the same bytes, on macOS and Linux and
  wherever `node_modules` lives: rolldown's `// <path>` module comments are repo-relative, and a
  store path reached through a linked `node_modules` (a scratch copy) is written as
  `node_modules/.pnpm/…`, as in a regular install. `pnpm promote --check` builds both bundles into
  a temp directory, writes nothing, and exits 1 naming each committed bundle that differs from its
  build, with both sizes and sha256 sums. `promote` builds both before it writes either, and fails,
  naming the bundle, on any rolldown warning (rolldown keeps an unresolved
  import as an external and exits 0), on a module comment that still leaves the repo, and on
  anything in the output that loads a module other than a Node builtin (`import … from`, `import()`,
  `require()`, `createRequire`). A reviewer of a promote PR reads the source diff since the last
  promote (`git log -1 --format=%h origin/main -- tools/vendor/` names it; then
  `git diff <that>..HEAD -- packages pnpm-lock.yaml '*tsconfig*.json'`), not the bundle text,
  and confirms that the bundle is that source's build: `pnpm promote --check` on the PR head after
  `pnpm install --frozen-lockfile --ignore-scripts` (no lifecycle scripts from unprotected
  `packages/*/package.json`, as in CI), or the PR's re-run of that proof in `gate-exec`, which
  counts only while the PR leaves `tools/promote.mjs` unchanged, since `gate-exec` runs PR code.
  The module comments map every hunk of the bundle to a source file.
