---
covers:
  - "packages/cli/src/hook/edit*"
  - "packages/cli/src/hook/codecs.ts"
  - "packages/cli/src/hook/index.ts"
  - "packages/cli/src/hook/reason.ts"
  - "fixtures/hook/edit/**"
last_verified: 2026-12-04
status: verified
---

# hook edit

## Sub-features

- `aletha hook edit --harness claude|omp [--config <path>] [--budget <s>]` (#623, PRD J2 step 3)
  reads a harness's post-edit event on stdin, runs the `edit` rows of `.aletha/gate.json`
  (`--config`, relative to the working directory) over the edited files in the same process (the
  run of `gate run --edited`, budget 20 s unless `--budget`), and answers in the harness's format.
  It never blocks: the edit has happened, the answer is context. Exit 0 in every case; a missing
  or unknown `--harness` and a `--budget` that is no whole number ≥ 1 are commander usage errors.
- Claude Code (`PostToolUse`): `tool_name` `Write`, `Edit` or `MultiEdit` with
  `tool_input.file_path`, `NotebookEdit` with `tool_input.notebook_path`. A failed call (its
  `tool_response` is the error text, a string) and any other tool run nothing. Findings:
  `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"<context>"}}`;
  nothing to say: empty output.
- omp (`tool_result`): `toolName` `edit`, `write` or `ast_edit`, the paths in `input.path` and
  `input.paths` (each once); `isError: true` runs nothing. Findings: `{"additionalContext":"<context>"}`;
  nothing to say: `{}`.
- The context of a red run: `aletha: format and lint on the files you just edited`, the gate
  report capped like the stop hook's reason (`capReport`), and, when every red row is one the
  budget cut off, `not finished within the budget: <ids>`.
- Nothing to say, and nothing run: an event that names no file, and a config without an `edit`
  row (decided by reading the config first, so the refusal of `gate run --edited` is never
  matched by its text). A green run says nothing. A missing or invalid config, or a refused run,
  says nothing to the agent and writes one line on stderr:
  `aletha hook edit: <the gate's refusal>`.
- The edited paths reach `gate run --edited` as given: a path outside the working directory, a
  missing file, a directory or a symlink is dropped there (feature map `gate-run`).

## How to get to it (user POV)

A harness calls it, not a person: in Claude Code a `PostToolUse` hook with matcher
`Write|Edit|MultiEdit|NotebookEdit` running `aletha hook edit --harness claude`; in omp a
`tool_result` handler that passes `{toolName, input, isError}` to `aletha hook edit --harness omp`
and returns its JSON. By hand: `printf '%s' '{"tool_name":"Edit","tool_input":{"file_path":"src/a.ts"},"tool_response":{}}' | aletha hook edit --harness claude`.
This repo wires it in #624; `aletha init` writes it for other repos in #625. A repo whose
`.aletha/gate.json` has no `edit` row gets silence.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs hook-edit`. It copies
`fixtures/hook/edit/` (`.aletha/gate.json` with `no-todo`, whose `edit` prints each file holding
`TODO` and fails with `fix: resolve the TODO or file it as a ticket`, and `full` without `edit`;
`src/todo.txt` holding that marker, `src/clean.txt` without) and asserts the whole stdout and stderr of:
Claude Code's `Edit` of `src/todo.txt` (the context as `additionalContext`), `Write` of
`src/clean.txt` (empty), a failed `Edit` (empty); omp's `edit` of both files (the report of
`src/todo.txt` only) and a failed `edit` (`{}`); then, with a config of one row without `edit`,
omp's `write` (`{}`, no stderr); and with no config, Claude Code's `Edit` (empty, the gate's
`no config at .aletha/gate.json` on stderr).

## Gotchas

- A harness's own timeout must leave room above `--budget` (20 s by default) for starting the
  CLI and reading the config; #624 gives Claude Code's hook 30 s.
- The working directory is the harness's: a session started in a subdirectory finds no
  `.aletha/gate.json` there and says so on stderr, not to the agent.
- The unit tests (`packages/cli/src/hook/edit.test.ts`) pin the codecs, a run the budget cut off,
  and a real run with an absolute path and `/etc/hosts`, which `gate run --edited` drops.
