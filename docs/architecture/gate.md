# Gate: Stage 0, phases, config paths and rule-table enforcers

- **Stage 0.** `tools/` holds dependency-free ESM scripts (Node builtins only): standalone checks
  and helpers, no runner of its own. Its runner `tools/gate/run.mjs` and its `CHECKS` registry went
  in #404, once no row named it; every row of `.aletha/gate.json` runs through the product
  (`pnpm gate`, `node tools/gate/launch.mjs`). How the checks left the registry: `feature-map` and
  `map-drift` in #392: their rows of `.aletha/gate.json`
  are the product's built-ins `aletha/map-lint` and `aletha/map-drift`
  ([Self-hosting](self-hosting.md)). `format`, `lint`, `typecheck`, `test` and `boundaries` left
  it in #393, and its `--fix` with them: the rows `format`, `lint` and `boundaries` run the judged
  tree's `node_modules/.bin/prettier`, `eslint` and `depcruise` themselves, `typecheck` and `test`
  run the judge's scripts `tools/gate/checks/typecheck.mjs` (one `tsc --noEmit -p` per
  `packages/*/tsconfig.json`, each red config's output after `<config>:`) and
  `tools/gate/checks/test.mjs` (vitest with the worker count of
  `tools/gate/checks/test-workers.mjs`, outside CI under the machine-wide lock of
  `tools/gate/checks/test-lock.mjs`, so one suite runs at a time
  ([Gates side by side](parallel-work.md)); a bad `ALETHA_TEST_WORKERS` is red before vitest
  starts). `dead-code`, `repo-files`, `secrets`
  and `actions-pinned` left it in #394: their rows run the judge's
  `tools/gate/checks/<id>.mjs --root "$ALETHA_GATE_ROOT"` on its own, which calls the same
  `check(root)` and prints what `--row` printed ([Security checks](security-checks.md)).
  `agents-md`, `ratchet` and `review` left it in #395 the same way: their rows run the judge's
  `tools/gate/checks/agents-md.mjs --root …`, `tools/gate/checks/ratchet.mjs check --root …`
  ([Ratchet](ratchet.md)) and `tools/review.mjs check --root …`
  ([Independent review](review.md)); `ratchet.mjs update` and `review.mjs hash|check` without
  `--root` stay as agents run them by hand. The scripts share `tools/gate/checks/tool.mjs` (the
  `--root <dir>` argument after an optional subcommand, a usage error exits 2, the row's output
  and exit code). `codeowners` and `corrections` left it in #593: their rows are the built-ins
  `aletha/codeowners` and `aletha/corrections` with the former checks' fix texts, and
  `tools/gate/checks/codeowners.mjs` keeps only `--write`. `skills` left it in #599: its row is the
  built-in `aletha/skills` with the former check's fix text, once the product's frontmatter
  reader refused what Stage 0's did (#594, #606). `evidence` left it in #403: its row is the
  built-in `aletha/evidence` (the bundle is present, valid, every run passed and is current), and
  this repository's own rules over the record run as the row `proof-rules`
  (`tools/gate/checks/proof-rules.mjs`: the frozen `criteria.json`, no stored run of the test
  suite, `summary.md`). With that the registry was empty, and #404 deleted the runner.
- **Dead code (`gate:dead-code`, #114).** An unused file or an unused export in `packages/` or
  `tools/` is red, one line each with file, symbol and fix. The check
  (`tools/gate/checks/dead-code.mjs`) parses every module with the TypeScript parser of the judged
  tree's `node_modules` (`ts.createSourceFile`: syntax only, no program, nothing of the tree runs,
  so phase `static`) and builds the import graph itself. knip was not taken: 6.48.0 resolves to 62
  packages (44 of them per-platform native bindings of `oxc-parser` and `oxc-resolver`) and loads
  tool configs through `jiti`; dependency-cruiser sees files but not imported names. Liveness is
  followed per top-level declaration: the top-level statements of every reached file run, and
  whatever live code references is live, within its module and through imports (`ns.x` of a
  namespace import reads `x`, any other use of `ns` all; `import()`, `require()` and
  `export * as` read all; `export … from` and `export *` pass a use on). So recursion,
  self-referencing types and cycles of dead declarations, within a module or across modules, keep
  nothing alive; comments, JSDoc included, are never read. An export production code does not
  reach is dead; one only tests reach is "used only by tests", and a production file only tests
  reach is dead too. Type-only exports count like values. A CommonJS module (`.cjs`, `.cts`, or
  one that reads `module.exports`) is red: its exports are not tracked. What runs on its own is
  data, once, with a reason each:
  `tools/gate/checks/dead-code.json` (protected) lists the analysed globs, the skipped ones
  (`tools/vendor/**`), and the entries by kind: `public` (exports read from outside the graph and
  not judged: each package's `src/index.ts`, #292; the tracker tests' stub `gh`), `script` (the
  `aletha` bin, every `tools/` file a command, hook or workflow runs), `test`, `support` (test
  helpers), `importer` (files outside the analysed globs whose imports count: the verify-aletha
  helper scripts and drivers, the omp hook, root configs). A glob of the file that matches no file
  is red too. A false positive is fixed in that file, never by a comment in the code. About 0.4 to
  1 s on this repo; `--changed` never skips it (its row has no `files`: a change anywhere can make
  an export unused). As #248 decided, it stays this repository's script for good; since #394 its
  row runs `tools/gate/checks/dead-code.mjs` of the judge on its own (it needs the judged tree's
  install for TypeScript, like `typecheck`).
- **Phases.** Every check declares `phase: "static"` (reads the judged tree as data; the only code
  of it that may load is protected config) or `"exec"` (runs the tree's code). Today the `test`
  row is the only `exec` one (every check left in Stage 0 is static); a new check that executes
  repo code other than protected config is `exec`.
  `--phase static|exec` selects a phase and intersects with `--only` (an empty selection is
  rejected). `--root <dir>` judges another tree: every check, tool binary
  (`<dir>/node_modules/.bin`), config path and git command uses `<dir>` instead of the checkout the
  script lives in. The one thing taken from the script's own checkout is judge code: its Stage 0
  scripts and its Stage 1 bundle. The product config (`.aletha/gate.json`, `aletha gate run`)
  carries the same split: a `run` check may set `"phase": "static"` or `"exec"`, and one without
  `phase` counts as `exec`, so a check nobody classified never runs in a static (judging) job;
  built-ins (`use`) are static. `aletha gate run --phase static|exec` selects like Stage 0 (an
  empty selection is refused, with or without `--only`); without it every check runs, as in the
  stop hook. Feature map `gate-run`; this repo's stop hooks run it without `--phase` (#246),
  `pnpm gate`, pre-push and CI switch in #247.
- **Explicit config paths.** Gate tools never search for their own config: the rows pass
  `--config` to ESLint, Prettier (plus `--ignore-path .prettierignore --no-editorconfig`) and
  dependency-cruiser on their command line, `checks/test.mjs` passes `--config` to Vitest and
  `checks/typecheck.mjs` `-p` to `tsc` (`run.mjs` did all of it before #393). A config a tool
  discovers on its own
  (a nested `eslint.config.js`, a `.prettierrc` in a package) is outside `protectedPaths` and could
  switch a check off from an unprotected file. `gate:repo-files` rejects a `CLAUDE.md`, which
  Claude Code reads instead of `AGENTS.md`, paths that differ only by case, and tracked
  `node_modules` paths, from which Node would load packages into the gate's tools.
- **Rule-table enforcers (`gate:agents-md`).** Each row of the rule table in `AGENTS.md` names at
  least one enforcer token, and each must resolve: `gate:<id>` to a row id of the judge's or the
  judged tree's `.aletha/gate.json` (both read as data, #387; a missing or unreadable one is red),
  `ci:<job>` to a job of `.github/workflows/*.yml`, any other token to an existing repo path, and
  `hook:<name>` to a
  hook that is really wired (#107): `tools/hooks/<name>.mjs` exists; `.claude/settings.json` parses,
  does not set `"disableAllHooks": true`, and has an entry `hooks.<Event>[].hooks[]` with
  `"type": "command"` that runs it (a simple command without redirection, pipe, list, substitution,
  `${…}` expansion or unclosed quote; `node` as the program and the script as the very next word,
  optionally after `$CLAUDE_PROJECT_DIR/`); and `.omp/hooks/pre/aletha.ts` names it in a string
  literal outside comments (an import specifier or a spawned path ending in
  `/tools/hooks/<name>.mjs`). A mention
  in a comment, another JSON key or an argument of another hook's command does not count; each
  unwired harness file is its own error line with the token, the file and the entry to add. The
  omp file is TypeScript and `tools/` has no parser, so a small lexer
  (`tools/gate/checks/agents-md-hooks.mjs`) strips comments and reads string literals. It cannot
  see whether a `pi.on(…)` handler reaches the literal (a path kept only in an unused type or a log
  message counts), and a quote or `//` inside a regular expression literal can mislead it. For
  Claude Code it does not judge the event an entry sits under, its `matcher` (one that matches no
  tool counts), or whether the arguments after the script are the ones the script needs. This repo
  ships no Cursor or Codex hook file, so neither is checked.
