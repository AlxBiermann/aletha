## Summary

Until now a proof and a review went stale whenever `main` changed any line of a file the PR also changes, so every merge that touched `docs/architecture.md`, the feature-map table or `packages/core/src/index.ts` forced every other open PR into another review round and another `ship`. Proofs and reviews are now keyed to the PR's own change: its changed lines plus the 3 lines around them, the same lines a reviewer sees in the diff. A merge of `main` that changes another part of such a file keeps them current; an edit inside or within 3 lines of the PR's changes, or a conflict resolved by hand, still makes them stale. Of the 28 such merges on 2026-11-22 and 23, 22 would have needed no new round.

## Changes

- A new key for proofs (`changeHash`) and the review record (`changedHash`): per changed file, the PR's own hunks with 3 lines of context against the point where it branched from `main`, each with the place in the file it sits at (so moving a reviewed edit elsewhere counts as a change); added, deleted, binary, symlinked and non-UTF-8 files count with their whole content. Your global git settings and diff options cannot change the key; only the repo's own attribute files shape the file contents it reads.
- The `evidence` and `review` checks accept both the new key and the old one (whole content of the changed files) while the old one still matches, so no open PR turns red when this merges.
- New records get the new key only once `main` has it; this PR's own records carry the old key, so today's `gate` on `main` can judge it.
- When `main` moves while an armed PR waits, `ship` now also updates the PR on GitHub if `main` changed a shared file away from the PR's changes, checked with a trial merge that never touches the working copy. It prints `ship: main changed <files> away from this branch's hunks; proofs and review stay current`.
- `docs/architecture.md`, the `review-pr` skill and the `work-ticket` skill describe the new rule and what it gives up.

## After merge

none

## Risks and deviations

- What you give up: a review is no longer repeated when `main` changes a part of a file the PR changes more than 3 lines away from the PR's own changes, just as it already was not repeated when `main` changed another file. A bad combination is still caught by `gate-exec`, which re-runs every proof on the up-to-date PR head before the merge, and by the run on `main` after it; a conflict or an edit within 3 lines still asks for a new review.
- PRs that are open when this merges keep their old-key records; the first time `main` changes one of their files they go stale as today and need one more round, after which they carry the new key.
- The old key stays accepted until #269 removes it, once no open PR holds an old-key record.
- 3 lines of context is a choice: 1 line would have kept 3 more of the 28 merges current but would miss an edit two lines above a new table row.
- Deviation from the ticket text: the key compares the two file versions directly instead of running `git diff <merge base> -- <file>`, and numbers where each hunk sits. The reviewer showed that without the place, an edit moved to another spot with the same surrounding lines kept the old review, and that the plain diff could be changed by attribute files on one machine. The behaviour the ticket asks for is unchanged.
- On rare occasions a `main` change further than 3 lines away still makes a review stale (for example a deletion between two of the PR's changes that git then shows as one); it never keeps a stale review current.
- This PR changes `docs/architecture.md` and is judged by the old rule until it merges: a merge of `main` that touches that file before you merge makes its review stale again.

## Untested until merge

- The catch-up path that updates a PR after a trial merge runs only on auto-merged PRs; it is tested against a stub of GitHub and real git, and runs live for the first time on the first agent PR after this merges.
- That GitHub's own merge of `main` into a PR gives the same files as the local trial merge is checked against the stub's `git merge`; if GitHub ever differs, the check after the update stops `ship` and cancels auto-merge.
