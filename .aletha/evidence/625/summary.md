## Summary

`aletha init` now writes the edit hook next to the stop hook, so a repo it sets up gets the per-edit feedback (PRD J2 step 3), not only the stop gate. Claude Code gets a `PostToolUse` entry in `.claude/settings.json`, and omp gets a `tool_result` handler in the `.omp/hooks/pre/aletha.ts` module. Cursor and Codex get no edit hook; `init` prints one line for each of them saying that per-edit feedback is not wired for it.

## Changes

- `planEditHook({harness, cli, existing})` in `packages/core/src/init-hooks.ts`: a pure sibling of `planStopHook` with the same refusals. For Claude Code it appends a `PostToolUse` group (matcher `Write|Edit|MultiEdit|NotebookEdit`, `<cli> hook edit --harness claude`, timeout 30) and keeps every other key and hook. A handler that already runs `hook edit --harness claude` gets no second group; like the stop hook, it only gets the current CLI line when that differs, so a rerun with another `--cli` moves both commands.
- The omp module that `init` writes now holds both handlers: `session_stop` as before, plus `tool_result` for `edit` and `write`, which runs `<cli> hook edit --harness omp` and hands its `additionalContext` to the agent. `ast_edit` is left out because it only previews.
- `aletha init` plans both hooks in one step and one file per harness (stop plan first, edit plan on top). After the path lines it prints one `hooks:` line per harness, for example `hooks: claude: stop and edit hook in .claude/settings.json` and `hooks: cursor: stop hook in .cursor/hooks.json; per-edit feedback is not wired for cursor`.
- Tests: `init-hooks.test.ts` (new file, merge, entry present, unparsable file, each harness), `hooks-plan.test.ts` (the planned commands run the real `hook edit` against `fixtures/hook/edit`) and `run.test.ts` (the `hooks:` lines). The `init` driver checks both hook files and runs the written edit command. The feature map `init` and `docs/architecture/init-hooks.md` describe the edit hook.

## After merge

none

## Risks and deviations

- A repo that `init` sets up has the edit hook wired, but it stays silent: the gate config `init` writes has no `edit` row yet. Follow-up #632 gives the rows that can take files an `edit` command.
- On a rerun, `init` rewrites an existing omp module (`updated`) because the module now holds the edit handler. That file was always written whole.
- `run.ts` and `run.test.ts` were not in the ticket's Scope; I added them to the issue because they print and assert the `hooks:` lines.
- The ticket says an entry that already runs `hook edit` is left as it is. The planner also gives such an entry the current CLI line, as the stop hook does (the ticket asks for the same merge rules). Otherwise a rerun with another `--cli` would leave the stop and edit commands on different CLIs.

## Untested until merge

- A live Claude Code or omp session in a repo set up by `aletha init`. The tests run the written commands and load the module with a stand-in for omp's API.
