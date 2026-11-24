# Gate: Stage 0, phases, config paths and rule-table enforcers

- **Stage 0.** `tools/` holds dependency-free ESM scripts (Node builtins only). `tools/gate/run.mjs`
  owns the ordered `CHECKS` registry: `format`, `lint`, `typecheck`, `test`, `boundaries`,
  `repo-files`, `secrets`, `actions-pinned`, `codeowners`, `skills`, `agents-md`, `corrections`, `feature-map`,
  `map-drift`, `ratchet`, `evidence`, `review`. Every check runs; each failure prints its tool
  output and a `fix:` line.
- **Phases.** Every check declares `phase: "static"` (reads the judged tree as data; the only code
  of it that may load is protected config) or `"exec"` (runs the tree's code). Today `test` is the
  only `exec` check; a new check that executes repo code other than protected config is `exec`.
  `--phase static|exec` selects a phase and intersects with `--only` (an empty selection is
  rejected). `--root <dir>` judges another tree: every check, tool binary
  (`<dir>/node_modules/.bin`), config path and git command uses `<dir>` instead of the checkout the
  script lives in. The one thing taken from the script's own checkout is judge code: its Stage 0
  scripts and its Stage 1 bundle. The product config (`.trellis/gate.json`, `trellis gate run`)
  carries the same split: a `run` check may set `"phase": "static"` or `"exec"`, and one without
  `phase` counts as `exec`, so a check nobody classified never runs in a static (judging) job;
  built-ins (`use`) are static. `trellis gate run --phase static|exec` selects like Stage 0 (an
  empty selection is refused, with or without `--only`); without it every check runs, as in the
  stop hook. Feature map `gate-run`; this repo's stop hooks run it without `--phase` (#246),
  `pnpm gate`, pre-push and CI switch in #247.
- **Explicit config paths.** Gate tools never search for their own config: `run.mjs` passes
  `--config` to ESLint, Prettier (plus `--ignore-path .prettierignore --no-editorconfig`) and
  Vitest, `--config` to dependency-cruiser and `-p` to `tsc`. A config a tool discovers on its own
  (a nested `eslint.config.js`, a `.prettierrc` in a package) is outside `protectedPaths` and could
  switch a check off from an unprotected file. `gate:repo-files` rejects a `CLAUDE.md`, which
  Claude Code reads instead of `AGENTS.md`, paths that differ only by case, and tracked
  `node_modules` paths, from which Node would load packages into the gate's tools.
- **Rule-table enforcers (`gate:agents-md`).** Each row of the rule table in `AGENTS.md` names at
  least one enforcer token, and each must resolve: `gate:<id>` to a `CHECKS` id, `ci:<job>` to a
  job of `.github/workflows/*.yml`, any other token to an existing repo path, and `hook:<name>` to a
  hook that is really wired (#107): `tools/hooks/<name>.mjs` exists; `.claude/settings.json` parses,
  does not set `"disableAllHooks": true`, and has an entry `hooks.<Event>[].hooks[]` with
  `"type": "command"` that runs it (a simple command without redirection, pipe, list, substitution,
  `${…}` expansion or unclosed quote; `node` as the program and the script as the very next word,
  optionally after `$CLAUDE_PROJECT_DIR/`); and `.omp/hooks/pre/trellis.ts` names it in a string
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
