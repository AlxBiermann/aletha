## Summary

The ticket asked for the two things the stop gate of #20 needs before it can run on every stop: a mode that checks only the files that changed, and a hard time limit. `trellis gate run --changed` now hands each check only the changed files it cares about and skips checks with none; every run gets a budget of 2 minutes by default, and a check that is still running when it ends is killed together with the processes it started. Nothing changes for how this repo is gated: `pnpm gate` still runs the Stage 0 script until #25.

## Changes

- `.trellis/gate.json` gets three optional keys: per check `files` (globs such as `**/*.md`, matched like `agentPaths`) and `changed` (the command to run on the changed files, with the placeholder `{files}`), and at the top `budgetSeconds` (default 120). Wrong values are refused with their key path: `changed` without `files` or without `{files}`, an empty `files` list, unsupported glob characters, a budget of 0, 1.5 or text.
- `trellis gate run --changed [--base <ref>]` lists the files changed since the branch left `origin/main` (committed, uncommitted and new files; deleted files left out; renamed files under their new name). A check without `files` runs as before; a check whose globs match nothing shows `– <id> (no changed files)`; a check with matches runs its `changed` command with exactly those files, each quoted so that spaces, quotes or a leading `-` in a file name cannot change the command. A file list too long for one shell command (over 64 KiB) runs the check's full `run` instead.
- `--changed` refuses with one line and runs nothing when it cannot list the files: outside a git repository, below the repository's top folder, or with a base that does not exist (it names the base and `git fetch`). `--base` without `--changed` and a `--budget` that is not a whole number of at least 1 are refused too.
- The budget covers the whole run (`--budget <seconds>` overrides it). A check still running at the end is killed with the processes it started and shown red with, for the default budget, "timed out after the gate's budget of 120 s" and how to fix it; every check after it is red with "not run". A run that runs out of time is never green.
- What a finished check leaves running in the background is killed as well, and the gate does not wait for a process that detached itself from the check. Stopping the gate with Ctrl-C or a terminate signal stops the running check first.
- The report keeps the layout of this repo's own gate; the comparison test with Stage 0 now also covers a skipped, a timed-out and an unrun check.
- The `verify-trellis` skill's `gate-run` map and driver cover the new mode and the budget; the `gate-protected-paths` map notes that its file matcher is now shared.

## After merge

none

## Risks and deviations

- The runner function that #175's stop hook will call is now asynchronous (it returns a promise), because only an asynchronous child process can be killed together with everything it started.
- Decided without asking: once the budget is spent, later checks are "not run" even if they would have been skipped; a check printing more than 256 MiB is stopped and reads `stopped: printed more than 256 MiB` (before: `cannot run: spawnSync /bin/sh ENOBUFS`); the reason line of a timed-out, killed or unstartable check is printed after the 40-line output cap, so it is never cut off; after a check's shell exits, the gate waits at most half a second for remaining output; a file list over 64 KiB falls back to the full `run`.
- Known limits: a process that deliberately leaves its check's process group (a daemon, `setsid`) survives the kill, though the gate no longer waits for it; a hard kill (`SIGKILL`) of the gate itself leaves the running check behind. `--changed` trusts the local `refs/remotes/origin/main`, so moving that ref makes checks skip: it narrows the local stop gate and is not a merge decision, which CI's full gate keeps making.

## Untested until merge

none
