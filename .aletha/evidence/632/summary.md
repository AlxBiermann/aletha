## Summary

A repository set up with `aletha init` now gets an `edit` command on its `ratchet` gate row. The edit hook that init wires for Claude Code and omp therefore reports, right after an edit, a new violation in the edited source files instead of staying silent. The rows that run package scripts (`lint`, `typecheck`, `test`) take no file list and get no edit command.

## Changes

- `initialGateConfig` gives the `ratchet` row an `edit` command: it keeps the edited files the ratchet ESLint config judges, lints them alone into a report of the run's own (`mktemp` under `.aletha/.cache/`, removed on exit), then runs `<cli> ratchet check --files … --eslint-json …`. With no such file it ends green.
- The file filter follows the ratchet config (same extensions, TypeScript only in a TypeScript repository, same ignored folders), because `ratchet check --files` refuses a file ESLint did not lint.
- `initialGateConfig` takes a required `typescript` flag; `aletha init` passes the detected value, and every other caller passes its own.
- Unit tests pin the edit command and show no other row has one; an end-to-end test runs `init`, adds a complexity threshold, creates the baseline, and gets the complexity finding back from the written Claude Code edit hook, also from two runs at the same time, with no report left behind.
- `docs/architecture/init-hooks.md`, `docs/architecture/init-gate.md` and the `init` feature map say what init now writes; the `init` drive now also checks that only the `ratchet` row has an edit command, and it passed.

## After merge

none

## Risks and deviations

- Files outside Scope: `packages/cli/src/init/setup/plan.ts` (passes the detected `typescript` to `initialGateConfig`); `packages/cli/src/init/gate-plan.test.ts`, `packages/cli/src/level/level.test.ts` and `packages/core/src/repo-signals.test.ts` (pass the now required `typescript`), with the feature map `level.md` that covers the last two (`last_verified` set, drive passed); `.agents/skills/verify-aletha/drivers/init.mjs` (checks the written edit rows, and a comment and message that still said the gate has no edit row); `docs/architecture/init-gate.md` (describes the ratchet row's edit command).
- A manual `gate run --edited` over files the ratchet config does not lint shows `ratchet` green although nothing was judged; the docs say so.
- The ratchet config init writes has no size or complexity thresholds, only the plugin's presets. So in a repository as init leaves it the edit command reports preset-rule violations, and complexity violations only after the repository adds a threshold. The P2 test adds a `complexity` threshold to the written config for that reason; the gate config and hook file are used exactly as init wrote them.
- `tools/vendor/aletha.mjs` still bundles the old `initialGateConfig` until it is rebuilt.
- The test links ESLint and the plugin from this checkout instead of installing them.
- Until ESLint and the plugin are installed and a baseline exists, an edit of a source file makes the row red after each edit, with the row's install fix.

## Untested until merge

none
