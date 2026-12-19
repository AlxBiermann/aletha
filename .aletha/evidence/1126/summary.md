## Summary

The ticket asked for one shared way to hand the usage of an advisory call to the existing `aletha usage record`, without a new command and without a live producer. A command can now stage a call's metadata privately for the ticket branch it runs on, and `usage record` imports each staged call exactly once into the ticket's usage file. Nothing stages calls yet, so a user of the repo sees no change until a later ticket connects the decision client.

## Changes

- `bindAdvisoryUsage` binds the work tree, the state root and policy, the ticket and the branch instance at capture and returns a `stage` operation, or nothing when there is no ticket context. The ticket never comes from the caller.
- A staged call is one private file under the ignored usage cache, keyed by work tree, branch, branch instance and ticket. It holds no branch name, path or request.
- `usage record` imports only the calls of its own work tree and branch instance. It rebuilds each line from validated fields and keeps the call ID, time and measurement.
- A replay, also after an import that stopped before its cleanup, adds no line. A staged file is removed only once its call is in a usage file.
- With `"usage": "local"` at capture or at import the call stays in the local usage file and is never promoted to the bundle later. In local mode everything stays in the local folder.
- Invalid, foreign, conflicting and symlinked input stays staged, prints only a count, and makes the command exit 1. A bad staged file does not stop the sessions or the valid calls next to it. When a usage file of the ticket is invalid or a symlink, or the staging folder is a symlink, no call of that run is imported and all stay staged. When a usage file cannot be appended to, the calls bound for it stay staged.
- The session count, the warning without a session and `--allow-none` behave as before. A call is not a session.
- New offline driver and feature map `usage-record`, a synthetic fixture, and a section in `docs/architecture/usage.md`.

## After merge

none

## Risks and deviations

- Scope gained `packages/cli/src/index.ts` (issue edited before the edit). The gate check `dead-code` keeps an export with no production caller only through the package entry, as it does for `decide`. The Ready tickets #1109, #1110, #1149, #1150 and #1152 list that file and cannot start while this one is in flight.
- The branch instance is the branch's oldest reflog entry. An expired or disabled reflog or a moved work tree orphans staged calls instead of charging them elsewhere. A branch deleted and created again at the same commit in the same second counts as the same branch.
- Two `usage record` runs at the same moment in one work tree can append one call twice. The reader counts an identical line once. No lock was added, because a lock left by a killed run would block later imports.
- The session lines of the stop recorder are appended as before, without the new symlink checks. Changing that file is outside this ticket.
- One sentence of the existing "Rollout" paragraph in `docs/architecture/usage.md` was corrected, because `usage record` no longer appends only session snapshots.
- The vendored bundle in `tools/` is not promoted here, so this repo's own `ship` does not import calls yet.

## Untested until merge

none
