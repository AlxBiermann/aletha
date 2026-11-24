## Summary

You asked to take three points of the appendix "Verifikation nach dem Claude-Code-Team" into the MVP: H-1 hands over to a human after three red rounds, H-3 lets CI judge with the default branch's gate tools and policy and protects the reviewer's rules, and the new P0 requirement G-5 forbids flaky-test workarounds. `docs/prd.md` now carries exactly the ticket's German wording, word for word, and nothing else in it changed; the other nine appendix points are untouched. `docs/architecture.md` changes in one table row. No code changes: the stop guard's three rounds, the `test` preset and the reviewer's rules as a protected path are separate tickets.

## Changes

- Point 1, H-1 row (`docs/prd.md` line 157): requirement gains "Nach drei roten Runden in Folge hört der Agent auf zu reparieren und übergibt an einen Menschen"; acceptance replaced by the ticket's three sentences ending in "Am Merge wird nie durchgelassen".
- Point 2, H-3 row (`docs/prd.md` line 159): requirement gains "und die Regeln des Reviewers" and the sentence on CI judging with the default branch's gate tools and policy; acceptance gains "Ein PR, der ein Gate-Werkzeug oder die Politik lockert, wird noch nach dem Stand des Default-Branch geprüft".
- Point 3, new G-5 row (`docs/prd.md` line 152), directly after G-4, priority `P0 · MVP`, four columns like every other row.
- Point 4, count sentence above the table (`docs/prd.md` line 137): "15 P0-Anforderungen"; the table now has 15 rows with `P0 · MVP`.
- Point 5, principle 7 (`docs/prd.md` line 74): new last sentence "CI urteilt mit dem Stand des Default-Branch, nicht mit dem des PR."
- Point 6, Quellen (`docs/prd.md` line 287): last bullet links "Addy Osmani: How the Claude Code team thinks about verification, claude.dev, 16.11.2026" to the URL the ticket gives.
- Point 7, Module map (`docs/architecture.md` line 52): the Guardrails row lists the preset `test` under Code and "G-5 (preset `test`)" under MVP; the table's column widths stay as they were.

## After merge

none

## Risks and deviations

Point 7 also names the preset `test` in the Code column next to `react`, `electron` and `node`, so the row says where G-5 lives; the MVP column alone would have said the same with less context. Until the `test` preset ships (ticket #342), the module map names a preset that does not exist yet, as it does for the other planned modules.

## Untested until merge

none
