## Summary

Local mode needs a tracker without GitHub. This change adds the local task store: a task is
`.aletha/tasks/<N>.md` (title and body) plus `.aletha/tasks/<N>.json` (status, priority, size,
parent and the other record fields) in the repository's local folder. The new commands
`aletha task new`, `list`, `show` and `set` file and read them; in a repository whose tracker is
not `local` every one of them says so and does nothing.

## Changes

- `packages/core/src/task.ts`: `parseTaskFile`, `lintTaskBody` (this repo's ticket grammar without `## PRD` and `## Related`, each problem naming its line) and `parseTaskRecord` (strict zod schema, `id` equal to the file's number).
- `aletha task new <file.md>` files a requirement (`Backlog`, default) or a linted `Ready` task and prints `#<N>`; the number is taken by linking the complete record into place, so two runs never share one.
- `aletha task list` and `aletha task show <N>` print the tasks; `aletha task set <N>` changes status (`Backlog`, `Ready`), priority or size, and refuses `In progress` and `Done` by hand.
- Every command refuses, naming the file, a stray entry, a record that does not parse and a body or record without its other half.
- Feature map `task` and its driver; `docs/architecture/local-mode.md` has the formats and the built line, `module-map.md` names `cli/src/task`.

## After merge

none

## Risks and deviations

- A record without its body (not only a body without its record) is refused too: `new` writes the record first to take the number, so that is the other half-written state.
- `task list` on an empty store prints `no tasks` (the ticket names no output for that case).

## Untested until merge

none
