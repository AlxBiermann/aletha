## Summary

The ticket asked to bring the gate check `tools/gate/checks/actions-pinned.mjs` under the ratchet's complexity and depth thresholds without changing what it accepts or reports. Its four over-threshold functions are split into small functions driven by tables, and the file leaves `.aletha/baseline.json`. For a user of the repo nothing changes: the same workflow lines pass, the same lines are refused with the same messages, and the check's test file is untouched.

## Changes

- `parseValue` looks up one reader per value kind by the value's first character (`VALUE_KINDS`: block scalar header, single-quoted, double-quoted, flow sequence, flow mapping); the shared tail after a token and the plain scalar have their own functions.
- `readLine` is split into the line grammar (`lineForm`: non-ASCII, blank and comment lines, document markers, unkeyed lines) and the value check (`valueCheck`).
- `workflowProblems` carries `{ block, scalar }` as one state object through an ordered table of line handlers (`LINE_STATES`: ambiguous character, inside a block scalar, comment under a scalar, line continuing a scalar, structure line); the loop holds no nested `if` and the state is copied, never mutated.
- `usesProblem` reads the unquoted reference through a small `unquoted` helper; message texts that the handlers return are constants with unchanged wording.
- `.aletha/baseline.json` no longer lists the file (complexity 21, 19, 15, 11 and max-depth 4 gone); `.agents/skills/work-ticket/references/refactoring.md` gains the recipe "Turn a line loop with carried state into a state table".

## After merge

none

## Risks and deviations

- `main` did not differ from the counts the ticket names: the file held complexity 21, 19, 15, 11 and max-depth 4 when this started.
- `tools/` is protected, so the PR waits for the owner's merge.

## Untested until merge

none
