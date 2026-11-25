## Summary

The review step already records, for every ticket, what a second agent found wrong in the author's work (`.trellis/evidence/<N>/review.json`). `trellis correct collect` now turns each `blocker` and `major` finding of those records into an `unclassified` entry of the correction queue, so reviewer corrections feed the correction loop next to reverts and workaround comments. It also stops scanning the evidence folder for workaround comments: on this repo that removes four false entries that came from quoted text in `.trellis/evidence/10/review.json`. Collected over this repo's history up to `9ed74c6` (since 2026-11-17), `collect` now finds exactly 102 review findings (14 blocker, 88 major in 78 records) and nothing else.

## Changes

- `collect` reads every `review.json` a commit on `main` added, as it was in that commit, and adds one entry per `blocker` or `major` finding, whatever its resolution (`fixed`, `ticket:#n`, `wontfix: …`); `minor` and `nit` findings add nothing.
- Each entry has the commit's date, a source that points at the finding (`<GitHub blob URL of the record at that commit>#finding-<i>`, or `<sha>:<path>#finding-<i>` without a GitHub remote) and a one-line note such as `review finding: major, fixed on #173 at packages/cli/src/gate/run-exec.ts:81: Killing the gate leaves the running check behind. …` (clipped at 200 characters).
- A second run adds nothing; a record edited by a later commit is not read again; a record that does not parse is named on a `skipped …` line and `collect` still exits 0.
- The summary line counts the new kind: `(0 revert, 0 workaround comment, 2 review finding)`.
- The workaround-comment scan leaves out everything under `.trellis/evidence/`.
- New product schema for review records (`packages/core/src/review.ts`) with the same rules as the Stage 0 check `review`; a shared case file (`fixtures/review/cases.json`) and a test keep both validators in step and check every `review.json` in this repository with both.
- `docs/architecture.md` ("Repo contracts", "Correction loop") and the `correct` feature map describe the new signal.

## After merge

none

## Risks and deviations

- Tightened the ticket before start: added P4 (the whole-history count over a fixed commit, which is also the rejecting proof for the four false entries from `.trellis/evidence/10/review.json`), `collect`'s help text and the matching Scope line. A Scope line for `.trellis/baseline.json` was dropped again because it overlapped #171; no ratchet count changed.
- Changed P4 after start, on a review finding: it now also checks that exactly two entries come from #173's record (before, one would have been enough to pass).
- `collect` (now about 72 lines, limit 60) and `collectCorrections` (5 parameters, limit 4) were already over the size limits and are still allowed only by `.trellis/baseline.json`; this ticket made `collect` longer. Shrinking them here would have needed a baseline change outside the Scope, so follow-up #322 splits them and lowers the counts.
- P4 clones this repository into a temp folder to get a `main` branch at a fixed commit; it never writes into this repository and does not use the `with-copy` helper, which copies files without their history.
- `parseReviewRecord` takes the issue number of the record's folder as a second argument, because the record's `issue` must match it (as in Stage 0).
- The product schema does not check whether `changedHash` matches the branch: that needs git and stays with Stage 0.
- The workaround-comment scan now ignores a tagged comment in any file under `.trellis/evidence/`, including one that is not a review record or transcript.

## Untested until merge

none
