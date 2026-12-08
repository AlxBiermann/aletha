## Summary

A new command, `aletha hook start --harness claude|omp`, records the state of the git work tree a harness session starts on, the first step of #646: the stop hook will later let a session that changed nothing stop on a ticket branch (#732). It writes `.aletha/.cache/sessions/<sha256 of the session id>.json` with a fingerprint of the branch, HEAD, `git status` and the content of every file status lists; a later start of the same session keeps the first record. Nothing calls it yet: `aletha init` wires it in #733 and this repository's own hooks in #734, so nothing changes for a user of the repo until then.

## Changes

- `aletha hook start --harness claude|omp` reads `session_id` from the harness's session-start JSON and writes the session's record under the work tree's top level. It always exits 0 with empty stdout (Claude Code adds a `SessionStart` hook's stdout to the session's context); no session id, no git work tree or a write failure record nothing and say why in one stderr line.
- The first record of a session id wins: a restart, resume, compact or clear with the same id keeps it, so a session cannot launder its own edits by restarting. An invalid record is replaced.
- The fingerprint (`packages/cli/src/hook/fingerprint.ts`, for the stop hook to reuse) changes on any change git sees, whichever tool made it: a second edit of an already modified file, a new untracked file, a staged change, a commit, a checkout, a deleted or renamed file. Git-ignored files and Aletha's own `.aletha/.cache/` do not count.
- The record's path and schema are in `packages/core/src/session-start.ts` (`sessionStartPath`, `parseSessionStart`).
- New architecture section `docs/architecture/session-start.md`; `docs/architecture/worktrees.md` names the records among the per-worktree cache files. The `hook-stop` feature map and driver cover the new command; the `hook-edit` map was re-driven because the shared `index.ts` changed.

## After merge

none

## Risks and deviations

- Only files `git status` lists are read. Ignored files are left out on purpose (`node_modules`, build output and logs change on their own); a session that changes only ignored files counts as having changed nothing. A large untracked directory that is not ignored costs one read per file: 2000 small files took 0.2 to 0.3 s on a laptop.
- `.aletha/.cache/` is left out of the fingerprint by a pathspec even where it is not ignored, since the hooks write their state there while a session runs. The stop hook's token usage file `.aletha/evidence/<N>/usage.jsonl` is part of the tree, so #732 has to compare before it records usage.
- Two sessions editing one checkout at once still share one verdict; that stays with `wip.maxInProgress` and worktrees, as #646 says.
- The record has the trust of the `blocked-<N>` marker: an agent could write either. It only lets a session stop; pre-push and CI still gate the merge.

## Untested until merge

- A live Claude Code or omp session calling the hook: no harness calls it before #733 and #734.
