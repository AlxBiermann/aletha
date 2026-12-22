# Stage 1 and promote

- **Stage 1.** `pnpm promote` (`tools/promote.mjs`) bundles `packages/cli` (entry `src/bin.ts`;
  `@aletha/core`, `commander` and `zod` inlined; the version from `packages/cli/package.json`
  through a JSON import) into one ESM file, `tools/vendor/aletha.mjs`, that loads only Node
  builtins, plus a verify skill's own code under `aletha verify` (the one admitted import, below).
  The bundler is rolldown, a root devDependency pinned to the exact version vite already
  pulls in (so the lockfile gains no package and no install script), run through its binary with
  every option on the command line: no bundler config file is read, and the tsconfig is named
  (`packages/cli/tsconfig.json`, which extends `tsconfig.base.json`; both protected) instead of
  discovered. Gate checks backed by the product call only the bundle of the judging checkout:
  never the `packages/` sources of the tree under test, never the judged tree's bundle. Today this
  is `ratchet` ([Ratchet](ratchet.md)), whose script `tools/gate/checks/ratchet.mjs` runs the bundle through
  `tools/lib/bundle.mjs`, and the rows `feature-map` (`aletha map lint`) and `map-drift`
  (`aletha map drift --base refs/remotes/origin/main`): since #392 they are the product's built-ins
  `aletha/map-lint` and `aletha/map-drift`, which the CLI that runs the gate runs itself, here the
  judging checkout's vendored bundle (before, Stage 0's `tools/gate/checks/feature-map.mjs` ran the
  same commands through `tools/lib/bundle.mjs`). Both are phase `static`: the only code that runs
  is the judge's bundle and `git`, with the judged tree as working directory, reading its map files
  and history as data; they need nothing from its `node_modules`. A check passes only on exit 0
  with the bundle's result line naming at least one map file (`map lint ok: <n> file(s)`,
  `map drift ok: <n> map file(s), …`).
  - In CI they run in the job `gate`, inside
    `node base/tools/gate/launch.mjs --phase static --root pr` (#387; before, Stage 0's
    `base/tools/gate/run.mjs`): the bundle from `base/tools/vendor/` (the default branch's tip),
    working directory `pr/`. `gate-exec` does not run them.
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
  `require()`, `createRequire`), but the one admitted import, or that runs code from outside it
  (below, "Code the bundle may run"). The guard reads the bundle by
  syntax (#503): the text matches of these forms are the candidates, as before, and the TypeScript
  parser of the root's `node_modules` (`tools/promote-parse.mjs`; syntax only, nothing of the
  bundle runs) says where string and template literal text lies. A candidate that lies in that
  text is text, not a load: `aletha init` writes hook modules and ESLint configs as template
  literals, and their `import` lines are no load of the CLI. A statement counts as text only when
  its whole match, through the specifier, lies in one literal; an `import(`, `require(` or
  `createRequire` when it starts in one (only whitespace may stand between the name and its `(`).
  Code inside a `${…}` substitution is code and still refused. Each pattern consumes only the
  start of its candidate, so a candidate dropped as text cannot swallow a real load after it on
  the same line. The literal ranges are the parser's own tokens (`node.getStart()` to `node.end`
  of each string literal and template head, middle and tail), which never cover a character of
  code; a bundle the parser reports a syntax error for is refused as a whole
  (`the bundle does not parse: …`), so no recovered parse decides. Comment
  lines stay ignored, and the admitted import is judged on every candidate, text included, as
  before. A missing `typescript` fails `promote` with the install hint, as a missing rolldown
  does. Loading `typescript` and parsing the 1 MB CLI bundle add about 0.2 s to a run of `promote`
  (#503 measured `--check` at 0.24 s before and 0.45 s after). A test builds the CLI bundle as `--check`
  does (into a temp directory) and runs this guard on it, so a product PR
  that adds a foreign import fails its own test run instead of the next promote. A reviewer of a
  promote PR reads the source diff since the last
  promote (`git log -1 --format=%h origin/main -- tools/vendor/` names it; then
  `git diff <that>..<commit> -- packages package.json pnpm-lock.yaml pnpm-workspace.yaml '*tsconfig*.json'`,
  `<commit>` being the last one `--lagging` printed, the newest whose sources it built), not the bundle text,
  and confirms that the bundle is that source's build: `pnpm promote --check --lagging` on the PR head after
  `pnpm install --frozen-lockfile --ignore-scripts` (no lifecycle scripts from unprotected
  `packages/*/package.json`, as in CI), or the PR's re-run of that proof in `gate-exec`, which
  counts only while the PR leaves `tools/promote*.mjs`, `tools/lib/sh.mjs` and the `promote` script in
  `package.json` unchanged, since `gate-exec` runs PR code.
  The module comments map every hunk of the bundle to a source file.
- **A promote branch behind `main` (#903).** A promote ticket proves
  `pnpm promote --check --lagging`, not `--check`: `--check` builds the newest sources, so each merge
  of a `packages/` change into `main` turned an open promote PR red once its branch was updated, and
  cost it a new bundle and a new review. With `--lagging` (`tools/promote-lagging.mjs`) the check
  names the sources and builds those:
  - The stated source is the newest commit of the branch (first parent, after the merge base with
    `origin/main`) that changes a file under `tools/vendor/` by itself. Its `packages/`,
    manifests, lockfile and `tsconfig.base.json` are written to a temp directory with the checkout's
    installed dependencies, both bundles are built there, and the committed bytes must be equal.
  - When the branch changed one of those files by itself after that commit, the bundles must also be
    a build of the newest such commit. A changed test file therefore passes; a changed source that
    ends up in a bundle does not, nor does any such commit on top of newer sources merged from
    `main`: promote again. Commit sources before or with the bundle. If the
    bundle came first, `git revert` its commit and promote again.
  - A merge of `main` counts as the branch's own change only where it differs from git's own merge: a
    conflict resolved by hand, or an edit inside the merge commit. A merge of any other branch
    counts whole. Uncommitted changes to the bundles or their sources are refused by name.
  - The build uses the dependencies of the checkout. When `main` moved one that a bundle inlines, the
    bytes differ and the check names both versions (`inlined dependencies moved: …`): promote again.
    A lockfile change that touches no inlined package passes. Each inlined package must also have the
    version that the stated commit's own lockfile resolves, with the same lockfile entry (integrity,
    tarball) as at HEAD (`… inlines dep@1.1.0, which pnpm-lock.yaml of … does not resolve as HEAD does`), so
    a dependency installed ahead of its lockfile change is refused. A pnpm patch is not compared.
  - So a merge of `main` leaves proof, review (its change key holds only the branch's own hunks) and
    bundle valid, unless `main` changed a bundle too. The bundle then lags `main`, as every promoted
    one may. The check prints the commit it built; the PR's summary names it, and the reviewer reads
    the source diff up to that commit, not to the PR head. When it prints two, the last one counts.
- **The one admitted import.** `aletha verify host`, the child process of
  `aletha verify doctor|drive`, loads a verify skill's `app.mjs` and drivers with
  `await import(pathToFileURL(join(spec.skill, file)).href)` in
  `packages/cli/src/verify-skill/host.ts` (#368): the skill's code is the input of that command, so
  it cannot be inlined. `foreignImports` admits this one load (`ADMITTED_IMPORT` in
  `tools/promote.mjs`) and refuses every other one (`the bundle loads code from outside itself: …`). The load is
  admitted only when it is on a bundle line that rolldown's source map attributes to `host.ts`
  alone, with exactly the expected text, and when it is the only dynamic load from `host.ts` in the
  bundle: a second dynamic import in `host.ts` refuses both, as does the same expression in another
  module and any unrelated `import(x)`. `promote` builds with `--sourcemap hidden`, which writes the
  map beside the bundle in the temp directory and leaves the bundle's bytes unchanged. The guard
  uses the source map, not the `// <path>` module comment, because any module can print a line
  `// packages/cli/src/verify-skill/host.ts` through a template literal or a doc comment, and
  rolldown keeps both. The source map is rolldown's own record of which module produced each line,
  and source text cannot change it (rolldown ignores a `sourceMappingURL` in a source file).
  `tools/promote.test.mjs` builds small repos with the real rolldown to check each of these cases,
  including a forged module comment.
  - The second safeguard is that no gate path runs `verify`. `tools/lib/bundle-callers.test.mjs`
    reads every way this repository reaches the vendored CLI, and it parses no JavaScript. In
    `tools/` and `.omp/` it finds every `runBundle` call in the raw text. A call's
    subcommand is read only from an array literal of plain elements written in the call
    (strings, names, spread names, starting with two strings), or from a pinned call. There are
    pins for `ratchet check` in `tools/gate/checks/ratchet.mjs` (function `judge`), `gate run` in
    `tools/gate/launch.mjs` (helper `bundleArgs`), `hook stop` in `tools/hooks/stop.mjs`
    (function `launch`, and the module's head through the `BUNDLE_ARGS` lines), and the runner
    itself (`runBundle` in `tools/lib/bundle.mjs`, through its spawn of the bundle). A pin holds the sha256 of
    each function the arguments pass through, or of the module's head, and how often a name
    occurs. The call must occur once, inside its function. Any change there fails until someone
    looks at it and updates the pin. Any other argument is unreadable and fails.
    - The test also covers every command line in `.aletha/gate.json`, `package.json`,
      `.claude/settings.json`, `.githooks/`, `.github/workflows/` and `.omp/` that names
      `tools/vendor/aletha.mjs` or runs `aletha verify`, and every `use` row of
      `.aletha/gate.json`.
    - `gate run` runs a `use` row by starting itself with that built-in's `args` from `BUILTINS`
      in `packages/core/src/gate-config.ts`. Each built-in's `args` line is pinned verbatim, the
      whole table is pinned by its sha256, and so is how often `BUILTINS` occurs in the module.
      Any change to the table therefore fails this test, which is protected, so the change waits
      for a human.
    - Each subcommand must be on an allow-list: `gate run`, `gate publish` (the job `publish`
      of the gate workflow; it reads only a results file), `hook stop`, `hook edit` (the `edit`
      commands of the gate config), `ratchet check`, `ratchet update`, `evidence run`,
      `evidence rerun` and `evidence summary` (`tools/evidence.mjs` hands them over; they run
      the proof commands an agent gives or a record holds, but judge no tree), `usage record`
      (`ticket.mjs ship` before the evidence commit; it reads the policy JSON and the harnesses'
      session files, no code), and the built-ins `map lint`, `map drift`, `correct check`,
      `skills lint`, `gate codeowners`, `evidence check` (it reads the record and asks git;
      it runs no proof) and `receipt check` (it reads the receipt and bundle files and asks git
      for the base's policy and keys). `verify` fails with the reason that judged-tree code
      would run inside the judge. So does any use of the runner function other than a named
      import and a direct call.
    - The test pins the modules that name the bundle file, and the modules that start Node
      through `process.execPath`, `process.argv0`, `fork` or a `node` command. A module that newly
      starts Node in one of these forms changes that list and gets looked at. A new spawn inside a
      module already on the list, or in another form, is left to review, because the test cannot
      read what a spawn runs.
    - How `gate run` builds a built-in's command line, and the `run` helper of
      `tools/lib/sh.mjs` that the runner calls, are not read.
    - Inside the bundle, `host.ts` runs only as the `verify host` action and does nothing when
      the bundle loads.
  - The alternative, not taken here and still the owner's to choose, is to build the vendored
    bundle from a narrower entry without the `verify` commands. The guard would stay absolute and
    the judge would shrink. But "the promoted CLI" would then no longer be the whole product CLI,
    and `tools/promote.mjs` would need a second entry. The V-1 grooming already noted that the
    vendored bundle cannot serve `verify new|install`.
- **Code the bundle may run (#559).** Besides module loads the guard refuses, in code outside
  literal text and comment lines and each named with its line (`Function on line 12`): `import.meta.resolve`,
  the identifier `Function` (so `new Function(`, `Function(` and an alias like `const F = Function`),
  the identifier `eval`, the identifier `Worker`, the identifier `fork` (a call or the function
  taken as a value), and the identifiers `execPath`
  and `argv0` and `process.argv[0]` (also as rolldown's `process$1`), which start Node with a
  script of the caller's choosing (`tools/promote-code.mjs`). Admitted are the 9 lines
  `ADMITTED_CODE` lists, each by the module the source map attributes its line to and its exact
  text: the CLI starting its own entry (`process.execPath` with `process.argv[1]`) in
  `packages/cli/src/gate/run.ts` (`gate run` built-ins), `verify-skill/run-command.ts` and
  `verify-skill/cleanup.ts`; `aletha drive tty` starting `tty-holder.mjs`, the script beside the
  CLI that owns a session's terminal (`const holder = spawn(process.execPath, [holderFile, JSON.stringify(spec)], {` in
  `packages/cli/src/verify/tty-start.ts`, #1230; the vendored bundle has no such file beside it and
  no gate path drives a terminal); `aletha rules` naming the `npx` next to the running Node
  (`const NPX = join(dirname(process.execPath), "npx");` in `packages/cli/src/rules/run.ts`,
  #953), which it starts, another program and not code in the bundle's process; zod's
  `new Function("")` (`zod/v4/core/util.js`, its JIT probe) and
  `const F = Function` (`zod/v4/core/doc.js`, its JIT), which compile code zod builds from the
  bundle's own schemas; and commander's two lines in `lib/command.js` that launch an executable
  subcommand, which run only for a subcommand declared as one, and the CLI declares none. A
  module's candidates pass only all together, on lines of that module alone, when they are exactly
  its admitted lines; any other candidate of an admitting module refuses them all. A dependency's
  module is named from `node_modules/` on, without the pnpm store folder, so a version bump keeps
  the pin while the line text stays. Measured on the bundles of 2026-11-28: the ESLint plugin
  holds none of these forms; on the CLI bundle of 2026-12-09 (#953): exactly the 8 lines
  admitted then. Not read: a spawn of another
  program (`git`, `bash` for proof commands, Playwright), which runs that program and not code in
  the bundle's process, and spellings a text search cannot see (`globalThis["Fun" + "ction"]`, a
  `.constructor` chain, `node:vm`, `process.argv` destructured as `const [node] = process.argv`),
  which are left to the promote PR's review of the source diff.
