---
covers:
  - "packages/cli/src/hook/edit*"
  - "packages/cli/src/hook/codecs.ts"
  - "packages/cli/src/hook/index.ts"
  - "packages/cli/src/hook/reason.ts"
  - "packages/cli/src/hook/local*"
  - "fixtures/hook/edit/**"
  - "fixtures/hook/input/*-edit.json"
last_verified: 2026-12-22
status: verified
---

# hook edit

## Sub-features

- `aletha hook edit --harness claude|omp|cursor|codex [--config <path>] [--budget <s>]` (#623, PRD J2 step 3)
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
- omp (`tool_result`): `toolName` `edit` or `write`, the paths in `input.path` and `input.paths`
  (omp derives them for an `edit`), else the file headers of the `input.input` payload
  (`[PATH#TAG]` of hashline; `*** Add File:`, `*** Update File:`, `*** Edit File:` and the
  `*** Move to:` destination of `apply_patch` and `sloppy`), each once; `isError: true` runs
  nothing. A relative path, from a header or from `path`/`paths`, resolves against the event's
  `cwd` (the session's working directory, #630) when that is a non-empty absolute path; any other
  `cwd` is ignored and the paths stay as given. `ast_edit` is no edit here: its result is a staged
  preview with the files unchanged, and the later `resolve` emits no `ast_edit` result. Findings:
  `{"additionalContext":"<context>"}`; nothing to say: `{}`.
- Cursor (`postToolUse`, #1204): `tool_name` `Write` with `tool_input.file_path`; any other tool
  runs nothing, and a `Write` that names no file gives one stderr line. Findings:
  `{"additional_context":"<context>"}`; nothing to say: `{}`.
- Codex (`PostToolUse`, #1204): `tool_name` `apply_patch`, the files from the patch's
  `*** Add File:`, `*** Update File:` and `*** Move to:` headers in `tool_input.command`, relative
  to the event's `cwd`; a deleted file is none. A `tool_response` that reports a failed patch
  (`apply_patch verification failed`, an exit code other than 0) runs nothing. Findings come as
  Claude Code's do; nothing to say: empty output.
- The context of a red run: `aletha: format and lint on the files you just edited`, the gate
  report capped like the stop hook's reason (`capReport`), and, when every red row is one the
  budget cut off, `not finished within the budget: <ids>`.
- Nothing to say, and nothing run: an event that names no file, and a config without an `edit`
  row (decided by reading the config first with the core's `hasEdit`, the predicate
  `gate run --edited` selects with, so its refusal is never matched by text). A green run says
  nothing. Empty, unreadable or malformed stdin gives `stdin is no JSON; nothing run`; a valid
  array, scalar or `null` gives `stdin is no JSON object; nothing run`. These failures, a missing
  or invalid config, a refused run and any other failure say nothing to the agent and write one
  line on stderr: `aletha hook edit: <cause>`.
- `--local` (#926, `docs/architecture/local-mode.md`): for a hook in a harness's user-level
  files. Outside a git work tree, in a work tree that holds `.aletha/policy.json` and in a
  repository without a local folder with a policy it says nothing, not even on stderr, before it
  reads stdin (`localSides`, feature map `hook-stop`); a relative `ALETHA_HOME` is a cause on
  stderr. Otherwise it reads the local folder's `.aletha/gate.json` for an `edit` row and runs
  `gate run --edited` without a config path, so the local folder judges the edited files of the
  work tree. `--local` with `--config` is a commander usage error.
- The edited paths reach `gate run --edited` as given: a path outside the working directory, a
  missing file, a directory or a symlink is dropped there (feature map `gate-run`).

## How to get to it (user POV)

A harness calls it, not a person: in Claude Code a `PostToolUse` hook with matcher
`Write|Edit|MultiEdit|NotebookEdit` running `aletha hook edit --harness claude`; in omp a
`tool_result` handler that passes `{toolName, input, isError, cwd}` to
`aletha hook edit --harness omp` and returns its JSON; in Cursor a `postToolUse` hook with matcher
`Write`; in Codex a `PostToolUse` hook with matcher `^apply_patch$`. By hand:
`printf '%s' '{"tool_name":"Edit","tool_input":{"file_path":"src/a.ts"},"tool_response":{}}' | aletha hook edit --harness claude`.
This repo wires it in #624; `aletha init` writes it for other repos in #625. A repo whose
`.aletha/gate.json` has no `edit` row gets silence.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs hook-edit`. It copies
`fixtures/hook/edit/` (`.aletha/gate.json` with `no-todo`, whose `edit` prints each file holding
`TODO` and fails with `fix: resolve the TODO or file it as a ticket`, and `full` without `edit`;
`src/todo.txt` holding that marker, `src/clean.txt` without) and asserts the whole stdout and stderr of:
Claude Code's `Edit` of `src/todo.txt` (the context as `additionalContext`), `Write` of
`src/clean.txt` (empty), a failed `Edit` (empty); omp's `edit` of both files (the report of
`src/todo.txt` only), a failed `edit` (`{}`), a hashline `edit` that names `src/todo.txt` only in
its payload's header (the report), the header `todo.txt` with `cwd` the copy's `src` directory
(the report), and stdin that is no JSON (`{}`, the cause on stderr); then,
with a config of one row without `edit`, omp's `write` (`{}`, no stderr); and with no config,
Claude Code's `Edit` (empty, the gate's `no config at .aletha/gate.json` on stderr).

Then, in a fresh copy, the documented events of `fixtures/hook/input/cursor-edit.json` and
`codex-edit.json` with the copy's paths: Cursor's `Write` of `src/todo.txt` (the report as
`additional_context`) and of `src/clean.txt` (`{}`), Codex's patch of `src/todo.txt` (the report as
`additionalContext`), of `src/clean.txt` and one that failed (both empty).

Then local mode: a copy without its `.aletha/`, which goes with a local policy
(`fixtures/policy/cases/valid/tracker-local-without-board.json`) to the local folder
`aletha local path` names under a temp `ALETHA_HOME`: omp's `--local` `edit` of `src/todo.txt` gets
the report, Claude Code's `Write` of `src/clean.txt` nothing, `--local --config` a usage error;
outside git (stdin that is no JSON) and in a repository without a local folder `{}` with no
stderr; the work trees stay clean. A last copy with the local policy as its tracked policy reports
without `--local` and says `{}` with it.

## Gotchas

- No live Cursor or Codex session ran these hooks. That Cursor's `Write` has its path in
  `tool_input.file_path` is inferred: its hooks page shows no input of that tool
  (`docs/architecture/init-hooks.md`).
- A harness's own timeout must leave room above `--budget` (20 s by default) for starting the
  CLI and reading the config; #624 gives Claude Code's hook 30 s.
- The working directory is the harness's: a session started in a subdirectory finds no
  `.aletha/gate.json` there and says so on stderr, not to the agent.
- The unit tests (`packages/cli/src/hook/edit.test.ts`) pin the codecs (`ast_edit`, an
  `apply_patch` payload, derived paths winning over the payload, relative paths resolved against
  an absolute `cwd` and a relative one ignored), a run the budget cut off, a failure that is no
  gate refusal, and a real run with an absolute path and `/etc/hosts`, which `gate run --edited`
  drops. Their fake gate results carry `runGate`'s `red` (#865), which the edit hook does not read.
- Changes an omp `resolve` writes (the apply of an `ast_edit`) are not seen per edit; the stop
  hook still judges them.
- Only when omp gives no derived paths does the payload fallback matter, and two cases stay open
  there: a hashline `MV` names its destination in an operation, not a header, so a moved file is
  linted under neither name; and a call whose tool name is `apply_patch` (omp's wire name for that
  edit mode) is not read, because it is not confirmed that this name reaches `tool_result`.
- stderr gets one line: a refusal that lists problems keeps its first, which names the file.
- `packages/cli/src/hook/index.ts` also re-exports the stop hook's usage recording for
  `aletha usage record` (#640), registers `aletha hook start` (#731, feature map `hook-stop`) and
  `hook stop`'s `--base` (default the policy's `base` since #923); none changes anything here, but
  a change to that file drifts this map too.
