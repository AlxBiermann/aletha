## Summary

Local mode must not leave files in a repository's work tree. `aletha drive web` wrote screenshots,
videos and traces to `.aletha/.cache/drive/<session>/` at the git top level, which created an
untracked `.aletha/` folder in a repository without Aletha files. Now the default output folder
lies under the state root: the repository's local folder when local mode is set up, the work tree
as before otherwise. The printed path still starts with `.aletha/.cache/drive/`, so evidence can
register it once it reads the state root too.

## Changes

- Without `--out`, `aletha drive web` writes to `.aletha/.cache/drive/<session>/` under the state
  root (`stateRoot` of #922) and prints paths relative to it.
- A work tree that holds `.aletha/policy.json`, a repository without a local folder, a `.git`
  folder git does not take (empty, or skipped for an outer repository) and a folder outside git
  behave as before. With `--out` nothing changes either: the path is printed relative to the git
  top level and the local folder is not looked up.
- A relative `ALETHA_HOME` in a repository without its own policy is refused with one line
  `drive web: ALETHA_HOME must be an absolute path, got "<value>"`.
- The `drive-web` driver gets a local case: open and screenshot from a temp repository without
  Aletha files, the PNG in the local folder, `git status --porcelain` empty.
- `docs/architecture/drive.md`, `local-mode.md` and the `drive-web` and `local` feature maps name
  the default.

## After merge

none

## Risks and deviations

- `packages/cli/src/local/index.ts` and `.agents/skills/verify-aletha/features/local.md` are
  outside this ticket's Scope: the index now re-exports `LocalError`, `stateRoot`, `workTreeTop`
  and the type `LocalOptions` from `./folder.ts`, since this is their first user outside the
  module, and the `local` map that covers it says so (driven again). Another ticket of #918 may
  add the same line.
- A path printed in local mode is relative to the local folder; `aletha evidence artifacts` still
  looks such a path up in the work tree until evidence reads the state root (its own ticket of
  #918).
- In a repository without its own policy each `drive web` call without `--out` runs
  `git rev-parse` twice (to tell a real work tree top from a skipped `.git`, then for the local
  folder): a few milliseconds.

## Untested until merge

none
