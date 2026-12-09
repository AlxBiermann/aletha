## Summary

Local mode puts the hooks into a harness's user-level files, so they run in every session on the machine. This change gives `aletha hook stop` and `aletha hook edit` a `--local` flag: with it a hook gates only a repository whose Aletha files are in its local folder (`aletha local path`) and says nothing in every other session. Without `--local` both commands behave as before. `aletha usage record` now reads the policy and writes the usage file where the repository keeps its Aletha files.

## Changes

- `aletha hook stop --local` lets the session end with the harness's allow verdict and nothing on stderr outside git, in a work tree that holds `.aletha/policy.json`, and in a repository without a local folder.
- In a repository with a local folder, `hook stop --local` reads the policy and gate config there and writes the stop state, rounds and usage there; the blocked marker it looks for is there, and the default next step names that marker's full path.
- `aletha hook edit --local` is silent in the same three cases and otherwise runs the `edit` rows of the local folder's gate config over the edited files.
- `--local` together with `--config` is a usage error (exit 1).
- A relative `ALETHA_HOME` lets the stop through with one stderr line naming the problem, instead of blocking every session on the machine.
- `aletha usage record` reads the policy and appends the usage under the local folder when the repository uses one.

## After merge

none

## Risks and deviations

- Not listed in the ticket: a relative `ALETHA_HOME` means the hook cannot tell whether a local folder exists. The stop hook lets the session end with a stderr line instead of blocking. The edit hook names the cause on stderr.
- `gate run --record pre-push` (left open by #924) still records rounds only in a tracked setup. Local mode installs no pre-push hook, so there is nothing to record there; the stop hook's rounds go to the local folder. `local-mode.md` says so.

## Untested until merge

No live Claude Code, omp, Cursor or Codex session has run the hook from user-level files yet; the tests and drives call the command the way each harness does.
