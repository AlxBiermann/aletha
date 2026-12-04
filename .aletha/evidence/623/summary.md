## Summary

`aletha hook edit --harness claude|omp` is new: a harness calls it after a tool edited files, and it hands the agent the format and lint findings of exactly those files, with their `fix:` lines. That is PRD J2 step 3: the agent sees a problem right after the edit that caused it, instead of in a red stop round. It runs the `edit` rows of `.aletha/gate.json` (#621) and never blocks, because the edit has already happened. Nothing calls it yet: this repo wires it in #624, `aletha init` writes it for other repos in #625.

## Changes

- Claude Code (`PostToolUse`): `Write`, `Edit`, `MultiEdit` and `NotebookEdit` are read for the file they edited. The findings go into `hookSpecificOutput.additionalContext`. A failed call and any other tool run nothing.
- omp (`tool_result`): `edit` and `write` are read for `input.path` and `input.paths`, which omp derives for an edit; without them, for the file headers in the edit's own text (hashline `[PATH#TAG]`, `apply_patch` `*** Update File:`). The findings go into `additionalContext`. A call with `isError` runs nothing.
- The context starts with `aletha: format and lint on the files you just edited`, then the gate report, capped as the stop hook caps its reason, and the rows the budget cut off. The run's budget is 20 s unless `--budget`.
- The hook says nothing for a green run, an event without a file, or a config without an `edit` row. The last case is decided by reading the config first, with the same predicate `gate run --edited` uses (`hasEdit`, now in the core), not by matching the text of its refusal, as the #621 review asked.
- Unreadable stdin, a missing or invalid config, a refused run and any other failure also say nothing to the agent; one line on stderr names the cause. The hook always exits 0.
- New driver and feature map `hook-edit`, new section `docs/architecture/hook-edit.md` with one index line. The `hook-stop` map now lists its own files instead of all of `packages/cli/src/hook/**`, so the two maps do not overlap; both were driven green.

## After merge

none

## Risks and deviations

- **More files joined the Scope.** The `hook-stop` map covered every file under `packages/cli/src/hook/` and `fixtures/hook/`, so the new edit files would have counted as its files; its covers now name its own files. The shared predicate `hasEdit` moved into `packages/core/src/gate-config.ts`, so `run-edited.ts` and the `gate-run` map changed too. The issue's Scope lists all of them.
- **omp's `ast_edit` gets no per-edit feedback.** The ticket names `ast_edit`, but its result is only a staged preview with the files unchanged; the write happens later through `resolve`, which emits no `ast_edit` result. Linting at that point would judge the old content, so the hook leaves `ast_edit` out. The stop hook still judges what `resolve` wrote.
- **No Cursor or Codex codec.** As the ticket says, only Claude Code and omp get an edit hook for now.

## Untested until merge

none
