# The edit hook

`aletha hook edit --harness claude|omp` (`packages/cli/src/hook/edit.ts`, #623) is PRD J2 step 3:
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
  and edits nothing. omp's `tool_result` names the files in `input.path` and `input.paths`, with
  `isError` for a failed call. Both harnesses take the findings as context next to the tool result
  (`hookSpecificOutput.additionalContext`, `additionalContext`), never as a block: the edit has
  happened, and blocking a tool result would only hide it. Cursor and Codex get no edit codec yet.
- **Silence is the common answer.** No edited file, no `edit` row, a green run: the harness gets
  its empty answer. The hook decides "no `edit` row" by reading the config before it runs, so it
  never matches the text of `gate run --edited`'s refusal, which exits 1 like a red run. A missing
  or invalid config, or a refused run, is no finding about the edit: it goes to stderr, which the
  harness logs and the agent does not see.
- **What the agent reads.** `aletha: format and lint on the files you just edited`, then the gate
  report, capped as the stop hook caps its reason, and the rows the budget cut off when nothing
  that finished was red. The `fix:` lines of the rows carry the cause fix PRD J2 asks for.

Feature map `hook-edit`. The hook files that call it: this repo in #624, `aletha init` in #625.
