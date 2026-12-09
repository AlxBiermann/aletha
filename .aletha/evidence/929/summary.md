## Summary

Local mode keeps a repository's Aletha files in its local folder (`~/.aletha/<repo>/`), not in the
repository. Until now `aletha correct add`, `check` and `report` always used
`.aletha/corrections.jsonl` in the repository. Now, without `--file`, they use the queue under the
state root: the repository as before when it holds `.aletha/policy.json`, else the local folder.
`correct collect` and `correct propose` read committed history or a cited commit, so in local mode
they refuse to run without `--file` and say so in one line.

## Changes

- `aletha correct add|check|report` without `--file` read and write `<local folder>/.aletha/corrections.jsonl` in local mode and name that file by its absolute path in every message; the work tree stays clean.
- `aletha correct collect` and `aletha correct propose` without `--file` in local mode exit 1 with `correct <command>: not part of local mode: it reads …; pass --file <path> for a queue of your choice`, writing nothing.
- A relative `ALETHA_HOME` is refused by these commands as `correct: ALETHA_HOME must be an absolute path, got "<value>"`.
- A repository that holds its own `.aletha/policy.json`, and `--file`, behave exactly as before.
- The `correct` driver gets a local-mode case; `docs/architecture/correction-loop.md`, the `correct` feature map and the "Built so far" list of `local-mode.md` describe it.

## After merge

none

## Risks and deviations

- In a repository without any Aletha files and without a local folder, a relative `ALETHA_HOME` in the environment now makes `correct add|check|report|collect|propose` (without `--file`) refuse, where they used to ignore it. This matches `aletha local path`.
- `correct propose` validates the proposal file's schema before it refuses for local mode, so a broken proposal still gets its schema errors first.
- The shared driver environment (`.agents/skills/verify-aletha/scripts/drive.mjs`, `ENV`) still passes the caller's `ALETHA_HOME` to the driver's older cases. A relative `ALETHA_HOME` in the shell that runs `drive.mjs correct` would make those cases fail. `drive.mjs` is outside this ticket's Scope, so it is left as is; the unit tests of `packages/cli/src/correct` now set their own `ALETHA_HOME`.

## Untested until merge

none
