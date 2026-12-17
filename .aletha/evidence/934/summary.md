## Summary

Run `aletha task done` on a local task branch to check the work before marking it Done. Without CI, the command re-runs every proof and checks the whole gate on your machine. It leaves the branch local and unmerged.

## Changes

- Start from a clean tree on the branch that `aletha task start <N>` recorded.
- Explain a change to the frozen proof criteria with `aletha task done --criteria-changed "<what and why>"`. The new text, hash and reason are recorded even if a later check fails.
- Get a capture command for each missing proof, the name of any proof that fails or changes the tree, or the full report of a red gate.
- Close the parent when the last child finishes. Run `aletha task done` again to verify a Done task again.

## After merge

none

## Risks and deviations

Proofs and gate commands run in the current work tree, not a fresh checkout. If a command changes the tree, Aletha refuses completion and leaves the changes for you to inspect. When the repository itself holds the local tracker, the clean-tree checks ignore `.aletha/tasks/` and `.aletha/evidence/` as `aletha task start` does. With the local folder outside the repository, nothing is excluded.

## Untested until merge

none
