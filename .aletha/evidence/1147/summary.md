## Summary

#1147 asked for the pure decision steps that turn a validated transcript candidate (#1145) into
local advice. `@aletha/core` now exports `transcriptScreens`, `readTranscriptScreen` and
`readTranscriptClass`: one private yes/no question per new human turn, an `unclassified` queue row
only for a clear yes, and the guarded class suggestion of #1104 as advice to show next to that row.
No command, hook, policy or session reader calls them yet, so nothing changes for a user of the
repo today.

## Changes

- Each human turn whose source the queue does not hold under any class (dismissed and reclassified
  rows included) gets its own request with the one question
  `Does the human correct the agent's work in this message?` and a state of only
  `{"human":…,"agent":…}` (the agent text before it, or null); the source and date stay local.
- Only a reply strictly above 0.7 yields a row: `unclassified`, the candidate's source and date,
  `rule: null`, note `transcript: possible human correction; review locally`. No, unsure and
  unavailable (skipped, invalid or mismatched reply) yield nothing and stay distinguishable.
- For a clear yes the human text alone goes into the existing `buildCorrectionSuggestion` against
  the queue as read before the run; `readTranscriptClass` reuses `readCorrectionSuggestion`, so a
  proposal needs both orders, both companions and reports the lower probability. The row never
  changes, whatever the class step returns.
- Every complete request, model, questions and escapes included, takes at most 8,192 UTF-8 bytes
  (`TRANSCRIPT_REQUEST_MAX_BYTES`); a larger one is not sent: an unsent screen yields no row, an
  unsent class batch keeps the row for triage.
- The `correct` feature map records the steps; its drive ran again unchanged.

## After merge

none

## Risks and deviations

- `docs/architecture/correction-loop.md` is not in the ticket's Scope, so it does not describe these
  steps yet; the `correct` feature map does.
- A source given twice among the candidates is asked once, at its first copy (the rule of
  `newCorrections`); candidates of one validated session never repeat a source.

## Untested until merge

none
