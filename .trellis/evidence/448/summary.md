## Summary

Ticket #448 asked that the readers of git history keep finding evidence bundles and review records after the evidence folder moves, which the rename to Aletha (#449) will do with `.trellis/evidence/`. `packages/core/src/evidence.ts` now has `EVIDENCE_ROOTS`, the list of every folder bundles were ever committed under (today only `.trellis/evidence/`). `trellis metrics` and `trellis correct collect` look under each of them; everything that writes or checks the current tree still uses only `EVIDENCE_ROOT`. Nothing changes in this repository's output today: the history reads the same as before, commit by commit.

## Changes

- `metrics changes` and `metrics summary` read a commit's bundle under each evidence root and check it against the folder it sits in. A ticket with a bundle under two roots counts once, under the current root. A commit that only moves a bundle to another root does not get it as its own evidence; a move that also changes the record still counts.
- `correct collect` looks for review records under every root (one git pathspec each), so git sees a moved record as a rename and does not queue its findings again under the moving commit. It skips workaround comments under every root.
- A finding's `source` keeps the path the commit that added it used, so the pointer stays true. The queue's duplicate check and `occurrenceOf` read it as if it named the current root. A finding queued before a move is not queued again after it, by a fresh collect, or into a queue whose sources were rewritten to the new root.
- `squashCloseProblem` (`correct propose`) recognises a review finding under any root through the same parser.
- `collectCorrections` takes one scope object (GitHub repo, skip paths, roots) instead of five parameters; `.trellis/baseline.json` is lowered by two counts.
- Docs: one sentence each in `docs/architecture/metrics.md` and `docs/architecture/correction-loop.md`; six feature maps updated and re-driven.

## After merge

none

## Risks and deviations

- Scope grew before start (ticket edited): `correction-proposal.ts` and its test, `metrics/changes.ts`, `metrics/summary.ts`, `.trellis/baseline.json` and the `correct-propose` map. The `depcruise-electron-preset` map was dropped, because nothing in it covers `packages/core/src/index.ts`.
- `squashCloseProblem` recognises a review-finding blob URL on github.com only, the form `collect` writes and `occurrenceOf` already used. Before, it took `/blob/<sha>/` on any host.
- `packages/cli/src/metrics/git.ts` reads `process.env` on each git call instead of once at import, so the in-process tests can clear inherited `GIT_*` variables.
- For #449: after its rename script, `packages/core/src/evidence.ts` needs one hand edit. The line `export const EVIDENCE_ROOTS: readonly string[] = [EVIDENCE_ROOT];` becomes `export const EVIDENCE_ROOTS: readonly string[] = [EVIDENCE_ROOT, ".trellis/evidence/"];` (the script changes `EVIDENCE_ROOT` itself). Nothing needs to rewrite the queue's review-finding sources for this to work, and rewriting them does no harm.

## Untested until merge

- Only proof P6 reads this repository's real history. The former-root behaviour is proven only with the stand-in root `.former/evidence/` in temp repos, because the real second root exists only after #449.
