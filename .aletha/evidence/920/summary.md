## Summary

The PRD gets the owner's requirement of 2026-12-09 (#918): local mode for one developer without GitHub. It adds journey J5, the requirements H-4 and H-5 (P1 · Beta), and one sentence each on the secondary segment, principle 4 and compatibility. The count of P0 requirements stays 15.

## Changes

- `docs/prd.md`: journey J5 "Lokal allein: von der Anforderung zum verifizierten Branch" after J4, and the journeys' first sentence names five flows.
- `docs/prd.md`: rows H-4 (local mode) and H-5 (local task flow `aletha task`) after H-3.
- `docs/prd.md`: one sentence each in "Zielgruppen und Personas", principle 4 and the row "Kompatibilität".
- `docs/prd.md`: `Stand Dec 9, 2026` in the header line and a section "Stand der Umsetzung" with the row `H-4, H-5 | offen`.

## After merge

none

## Risks and deviations

origin/main had neither `Stand` in the header line nor a section "Stand der Umsetzung", which the ticket assumes. Your uncommitted PRD draft in the main checkout adds both in full. This PR adds them in the draft's format (header `Nov 17, 2026 · Stand Dec 9, 2026 · …`; the section after the prefix line, with the draft's table header and only the H-4, H-5 row, no intro paragraph). Committing the draft after this PR conflicts in the header line and in that section: keep the draft's version plus the H-4, H-5 row.

## Untested until merge

none
