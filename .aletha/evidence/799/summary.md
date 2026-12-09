## Summary

The ticket asked for one shared place where any linter that writes SARIF joins the ratchet `aletha init` plans, next to ESLint or instead of it, so each stack pack (#683 to #687) and Aletha's ast-grep rules (#821) add one entry instead of a ratchet of their own. The planner now takes `sarifSteps`, each `{ id, run, phase, admission }`: `static` steps run in the `ratchet` row after ESLint, `exec` steps in a new `ratchet-exec` row, and the baseline commands run every tool. Nothing changes for an adopter yet: the CLI passes no steps until the first stack's preset wires its table, and a JavaScript root keeps the same `.aletha/gate.json`, byte for byte.

## Changes

- `initialGateConfig` and `ratchetCommands` take `sarifSteps`. A step's `run` writes its SARIF logs into `{reports}`, which becomes `.aletha/.cache/ratchet-<id>/`. That folder is emptied before each run, and its `*.sarif` files go to `ratchet check --sarif`.
- A step that writes no log leaves the glob as it is, and `ratchet check` refuses it as a missing file, so the row turns red instead of passing.
- Rows by phase: the `ratchet` row (`static`) holds ESLint and the `static` steps. The new `ratchet-exec` row (phase `exec`) holds the `exec` steps. A row with no input is not planned. Only the `ratchet` row with ESLint keeps an `edit` command.
- `ratchetCommands` returns `check` and `checkExec` (each absent without its input) plus `init`, `update` and `admit`. Those three run ESLint and every step of both phases, so one baseline holds every tool's counts. `eslint` is now optional when a step is given. Each row's `fix` names its steps and the three commands.
- Steps are refused with one `InitGateError` line per problem, keyed `sarifSteps.<index>.<key>`: a bad or repeated id, a `run` without `{reports}`, an unknown phase, an admission path that is not a plain path below the root, and an admission path the policy `init` writes does not protect (so a change to it can never admit new rules without a human merge).
- Docs: `docs/architecture/init-gate.md` (new section "SARIF steps", the rows table, baseline mode), `init-policy.md`, `ratchet.md`, `stack-packs.md`.

## After merge

none

## Risks and deviations

- A step must exit 0 when its tool analysed the tree, whatever it found, and non-zero when it did not; it must not pipe the tool into a converter, because `/bin/sh` keeps only the pipeline's last exit. The planner catches only a step that writes no log: a tool that crashes after writing a valid empty log would read as clean, and `update` would lower its counts to zero. `docs/architecture/init-gate.md` states this rule for the stack tickets that add steps.
- The PR workflow's required check `aletha/judge` runs only `--phase static`, so it never runs `ratchet-exec`. A PR that adds clippy or SpotBugs findings passes it; the stop hook and the pre-push gate catch them. The doc names this gap for #685 and #686.
- Admission paths stand unquoted in the shell command, so the planner accepts only letters, digits and `. _ - + @ /`, with no `.` or `..` segment and no leading `/` or `-`. They must be files: a folder is not matched by the protected patterns, so only `.aletha/ratchet`, which the planner adds itself, admits as a folder.
- `RatchetCommands.check` is now optional, because a root with only `exec` steps has no `ratchet` row. An overload keeps it a `string` for callers that pass `eslint`, so no existing caller changed.
- `packages/core/src/index.ts` exports the new `SarifStep` type. The step type and its checks live in the new file `packages/core/src/init-sarif-step.ts`, which I added to the ticket's Scope: with them inside, `init-gate.ts` went over the 400-line limit.

## Untested until merge

none
