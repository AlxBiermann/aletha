## Summary

The ticket asked for one shared place where any linter that writes SARIF joins the ratchet `aletha init` plans, next to ESLint or instead of it, so each stack pack (#683 to #687) and Aletha's ast-grep rules (#821) add one entry instead of a ratchet of their own. The planner now takes `sarifSteps`, each `{ id, run, phase, admission }`: `static` steps run in the `ratchet` row after ESLint, `exec` steps in a new `ratchet-exec` row, and the baseline commands run every tool. Nothing changes for an adopter yet: the CLI passes no steps until the first stack's preset wires its table, and a JavaScript root keeps the same `.aletha/gate.json`, byte for byte.

## Changes

- `initialGateConfig` and `ratchetCommands` take `sarifSteps`. A step's `run` writes its SARIF logs into `{reports}`, which becomes `.aletha/.cache/ratchet-<id>/`. That folder is emptied before each run, and its `*.sarif` files go to `ratchet check --sarif`.
- A step that writes no log leaves the glob as it is, and `ratchet check` refuses it as a missing file, so the row turns red instead of passing.
- Rows by phase: the `ratchet` row (`static`) holds ESLint and the `static` steps. The new `ratchet-exec` row (phase `exec`) holds the `exec` steps. A row with no input is not planned. Only the `ratchet` row with ESLint keeps an `edit` command.
- `ratchetCommands` returns `check` and `checkExec` (each absent without its input) plus `init`, `update` and `admit`. Those three run ESLint and every step of both phases, so one baseline holds every tool's counts. `eslint` is now optional when a step is given. Each row's `fix` names its steps and the three commands.
- Admission paths: today's list, then `.aletha/ratchet` and each step's `admission` paths, each once. The policy `init` writes now protects `.aletha/ratchet/**`.
- Steps are refused with one `InitGateError` line per problem, keyed `sarifSteps.<index>.<key>`: a bad or repeated id, a `run` without `{reports}`, an unknown phase, or an admission path that is not a plain path below the root.
- Docs: `docs/architecture/init-gate.md` (new section "SARIF steps", the rows table, baseline mode), `init-policy.md`, `ratchet.md`, `stack-packs.md`.

## After merge

none

## Risks and deviations

- `RatchetCommands.check` is now optional, because a root with only `exec` steps has no `ratchet` row. An overload keeps it a `string` for callers that pass `eslint`, so no existing caller changed.
- A step must exit 0 when its tool ran, whatever the tool found (as the ESLint call lets its exit 1 through). A tool that exits non-zero on findings has to say so in its own `run`, for example `… || [ "$?" -eq 1 ]`. Any other non-zero exit turns the row red.
- Admission paths stand unquoted in the shell command, so the planner accepts only letters, digits and `. _ - + @ /`, with no `.` or `..` segment and no leading `/` or `-`.
- `packages/core/src/index.ts` is in Scope but did not need a change: `export * from "./init-gate.ts"` already exports the new `SarifStep` type.

## Untested until merge

none
