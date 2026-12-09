## Summary

Local mode needs a tracker without GitHub. This change adds the local task store: a task is
`.aletha/tasks/<N>.md` (title and body) plus `.aletha/tasks/<N>.json` (status, priority, size,
parent and the other record fields) in the repository's local folder. The new commands
`aletha task new`, `list`, `show` and `set` file and read them; in a repository whose tracker is
not `local` every one of them says so and does nothing.

## Changes

- `packages/core/src/task.ts`: `parseTaskFile`, `lintTaskBody` (this repo's ticket grammar without `## PRD` and `## Related`, each problem naming its line) and `parseTaskRecord` (strict zod schema, `id` equal to the file's number).
- `aletha task new <file.md>` files a requirement (`Backlog`, default) or a linted `Ready` task and prints `#<N>`; the number is taken by linking the complete record into place, so a run that read the folder before another filed its task takes the next free number.
- `aletha task list` and `aletha task show <N>` print the tasks; `aletha task set <N>` changes status (`Backlog`, `Ready`), priority or size, refuses `In progress` and `Done` by hand, and refuses any status change of a task that is `In progress` or `Done`.
- Every command refuses, naming the file, a stray entry, a record that does not parse, a file that cannot be read and a body or record without its other half.
- Feature map `task` and its driver; `docs/architecture/local-mode.md` has the formats and the built line, `module-map.md` names `cli/src/task`.

## After merge

none

## Risks and deviations

- A record without its body (not only a body without its record) is refused too: `new` writes the record first to take the number, so that is the other half-written state.
- `task list` on an empty store prints `no tasks` (the ticket names no output for that case).
- The task folder refuses every entry that is no task file, dot-files of an editor included, as the ticket asks; the refusal names the file to remove.
- The default tracker name `github-labels` is spelled in `packages/cli/src/task/store.ts`: core's policy module, which defines it, is outside this ticket's Scope.
- No shared fixture ties `lintTaskBody` to `tools/ticket/body.mjs`: the port is tested on its own cases; core may not import from `tools/`.
- No test starts two `task new` processes at the same instant: the test covers a run that read the folder before another filed its task; the exclusive link is what keeps live runs apart.

## Untested until merge

none
