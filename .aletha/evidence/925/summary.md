## Summary

Local mode needs `aletha evidence` to keep a task's proofs outside the repository. Now `aletha evidence run|check|rerun|summary|artifacts|page` store the bundle, transcripts, lock and page under the state root, which is the repository's local folder when the work tree has no `.aletha/policy.json`. The proofs still run in the work tree, and the change key is still measured there. A repository that tracks its Aletha files behaves exactly as before.

## Changes

- The branch prefix and `base` come from the state root's policy (under the gate, from the judge's policy, as before).
- `evidence.json`, its transcripts, `usage.jsonl`, the lock and the HTML page lie in the local folder at the same relative paths. `evidence.json` keeps its relative `transcript` values.
- Proofs run in the work tree's top folder, and the change key is measured there. In local mode the work tree's `git status --porcelain` stays empty.
- A stored artifact path that starts with `.aletha/` is looked up in the state root, and any other path in the work tree. So the media `aletha drive web` writes into the local folder can be registered and embedded in the page.
- In local mode, messages name files there by their absolute path: run lines, the missing record, `check` problem lines, `artifacts` refusals, `page:` and the lock. An invalid bundle names the local folder in its header.
- Under a local gate, `aletha/evidence` judges the local folder's bundle from the work tree. A relative `ALETHA_HOME` is refused.
- The `evidence` drive has a local-mode case. The feature map, `docs/architecture/evidence.md` and the "Built so far" list in `local-mode.md` describe the change.

## After merge

none

## Risks and deviations

- `docs/architecture/drive.md` still says that artifacts register from the local folder "once evidence reads the state root". That is now true, but the sentence is outside this ticket's Scope, so it is unchanged.
- `withEvidenceLock` and `commitRuns` now take an options object (`{ io, shownIn }`) instead of a bare `io`. They are internal to `packages/cli/src/evidence`, and their tests were updated.

## Untested until merge

none
