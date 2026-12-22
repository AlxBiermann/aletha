# The edit hook

`aletha hook edit --harness claude|omp|cursor|codex` (`packages/cli/src/hook/edit.ts`, #623) is PRD J2 step 3:
on every edit, format and lint run, and the messages name the fix. The stop hook reports the same
findings only when the agent wants to end, after many edits; the edit hook reports them after the
edit that caused them, while the agent still holds the change in mind.

- **What runs is data.** The hook runs the `edit` rows of `.aletha/gate.json` over the edited
  files, through `runGate` with `edited` in the same process: the run of `gate run --edited`
  ([gate runner](gate-runner.md)). A repo chooses its per-edit checks by giving rows an `edit`
  command; this repo gives `format`, `lint` and `ratchet` one in #624 (the ratchet over named files
  is `ratchet check --files`, [ratchet](ratchet.md)). The run has its own budget, 20 s unless
  `--budget`, because a harness waits for the hook before the agent's next step.
- **A codec per harness, as for the stop hook.** Each reads the harness's post-edit event and
  writes its answer. Claude Code's `PostToolUse` names the file in `tool_input.file_path`
  (`notebook_path` for `NotebookEdit`); a failed call carries the error text as `tool_response`
  and edits nothing. omp's `tool_result` names the files in `input.path` and `input.paths`, which
  omp derives for an `edit` (omp's hooks documentation, "Tool events"), with `isError` for a failed call; without them the
  codec reads the file headers of the edit payload itself (`[PATH#TAG]` in hashline mode, the
  `*** … File:` and `*** Move to:` headers in `apply_patch` and `sloppy` mode). Those headers are
  relative to the session's working directory. When a launcher runs the hook elsewhere (this
  repo's `tools/hooks/edit.mjs` runs it at the checkout root), they name the wrong file, so omp's
  codec resolves them, and a relative `path` or `paths`, against the event's `cwd` (#630); a
  `cwd` that is no absolute path is ignored and the paths stay as given. The module `aletha init`
  writes runs the hook in `ctx.cwd` already and sends it as `cwd` only so the event describes
  itself. omp's `ast_edit` is left out: its result is a staged
  preview with the files unchanged, and the write that `resolve` does later emits no `ast_edit`
  result, so linting it would judge the old content; the stop hook still judges what `resolve`
  wrote. Every harness takes the findings as context next to the tool result
  (`hookSpecificOutput.additionalContext`, `additionalContext`, Cursor's `additional_context`),
  never as a block: the edit has happened, and blocking a tool result would only hide it.
- **Cursor and Codex (#1204).** Cursor's `postToolUse` for the tool `Write` names the file in
  `tool_input.file_path`; an event of `Write` without a path gives one stderr line. Codex's
  `PostToolUse` for `apply_patch` holds the whole patch in `tool_input.command`: the files are
  those of its `*** Add File:`, `*** Update File:` and `*** Move to:` headers, relative to the
  event's `cwd`; a deleted file is left out. A patch Codex reports as failed
  (`apply_patch verification failed`, or an exit code other than 0) edited nothing. Where the
  pages were read, and what no page says, is in [init-hooks.md](init-hooks.md).
- **Silence is the common answer.** No edited file, no `edit` row, a green run: the harness gets
  its empty answer. The hook decides "no `edit` row" by reading the config before it runs, with
  the core's `hasEdit`, the predicate `gate run --edited` selects with, so it never matches the
  text of that run's refusal, which exits 1 like a red run. Unreadable stdin, a missing or invalid
  config, a refused run and any other failure are no finding about the edit: one line goes to
  stderr, which the harness logs and the agent does not see, and the hook exits 0, because a hook
  that failed must not stop the harness after an edit that already happened.
- **What the agent reads.** `aletha: format and lint on the files you just edited`, then the gate
  report, capped as the stop hook caps its reason, and the rows the budget cut off when nothing
  that finished was red. The `fix:` lines of the rows carry the cause fix PRD J2 asks for.

Feature map `hook-edit`. The hook files that call it: this repo in #624, `aletha init` in #625.
