## Summary

The ticket asked for the pure part of the evidence audit (#232): prepare one bounded question per stored proof and read the answer, without sending anything. `@aletha/core` now exports `buildEvidenceAuditQuestion` and `readEvidenceSupport`. No command uses them yet, so nothing changes for a user of the repo until #1109 and #1110: no request is sent, and no proof, gate or review verdict changes.

## Changes

- `buildEvidenceAuditQuestion(run, transcript, { strip, match })` returns one Noul question named `demonstrated` with fixed instructions. Its `state` is JSON of exactly `claim`, `command` and `transcript`; the proof id, the pattern, hashes, paths, artifacts and other runs stay out.
- The budgets are fixed in `EVIDENCE_AUDIT_LIMITS`: the encoded request takes at most 16384 UTF-8 bytes, and a transcript of at most 40 lines is kept whole when it fits.
- A longer transcript becomes an excerpt of the control-stripped text: the lines of the first `expectOutput` match and the last lines (at most 40, fewer when the bytes run out), in source order, each line once, with `[<n> lines omitted]` for each gap.
- Claim, command and transcript lines are never cut. When the claim, the command, the matched lines or the last line do not fit, the result is `{ id, skipped }` with the reason and no request.
- Core never evaluates a stored pattern: the caller injects a bounded matcher, which is asked only when lines are left out. A refusal, or a match outside the text, gives `matcher refused`.
- `readEvidenceSupport(id, result)` returns `supported` above 0.7, `not shown` below 0.3 and `unsure` between, both cutoffs included, with the proof id and the unrounded probability. A skipped call, an invalid response or a probability outside 0 to 1 gives `{ id, skipped }` without a probability.
- The feature map `evidence` describes the limits; its drive passes unchanged.

## After merge

none

## Risks and deviations

- The ticket left the budgets open. I chose 16384 bytes and 40 lines after running the new function over this repository's 2919 stored runs by hand (not a proof): 2905 get a question, the largest 16020 bytes. The other 14 are skipped with `matched lines do not fit`, because their match spans more lines than fit (patterns joined with `[\s\S]*`).
- The limits are constants, not parameters: a caller cannot widen what a request may hold. #1111 can change the constants after its evaluation.
- A transcript whose last line alone is over the budget gets no question. Cutting inside a line could turn `not ok` into `ok`.
- The request is measured without the model name, which the caller adds.

## Untested until merge

none
