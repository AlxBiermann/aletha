## Summary

Run `aletha task block <N> "<question>"` when a local task needs a human decision or the last stop round is still red. The session can end without losing the branch or frozen proof criteria. After the decision, run `aletha task set <N> --status Ready` and `aletha task start <N>` to resume.

## Changes

- The task moves to Backlog and `aletha task next` shows the question under `waiting:`.
- Blocking an unknown or Done task fails without writing. So does giving a blank question, a line break or a control character other than a tab.
- The local stop hook lets the blocked task stop. Setting it Ready clears the marker and question, so a red gate holds the session again.
- New local gate files show the block command for a human decision and for the final red round.

## After merge

none

## Risks and deviations

Existing local gate files are kept. To use the new prompts there, copy the two entries in `docs/architecture/local-mode.md` under `stop` in the local folder's `.aletha/gate.json`.

The issue scope now names `packages/cli/src/hook/blocked-task.test.ts` instead of `hook.test.ts` to keep the existing test file within its recorded size limit. Proof criteria are unchanged.

## Untested until merge

none
