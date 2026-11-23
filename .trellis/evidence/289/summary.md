## Summary

`trellis correct collect` used to write the kind of signal (`revert`, `workaround-comment`) as the class of a queue entry, so `trellis correct report` would have offered "revert" as a kind of mistake to enforce. Now every collected signal enters `.trellis/corrections.jsonl` with the class `unclassified`, and its note starts with the kind (`revert: …`, `workaround comment: …`). A human or the `correct` skill later gives each line a real class or `dismissed`. `report` never lists `unclassified` or `dismissed` and ends with a line saying how many entries wait for triage.

## Changes

- `collect` writes class `unclassified` and a note prefix per kind; its summary counts by kind: `(1 revert, 1 workaround comment)`.
- `report` leaves out the reserved classes `unclassified` and `dismissed`, however many entries they have, and prints `triage: <n> entries are unclassified; …` while any wait. A queue without `unclassified` entries prints exactly what it printed before; this repo's queue still prints nothing.
- `correct add --class unclassified` and `--class dismissed` are accepted like any other class.
- The queue's line format is unchanged (no new key), so Stage 0's `gate:corrections` accepts every existing and every new line; nothing under `tools/` changed.
- Entries collected before this change keep their class; `collect` still skips their `source`, so it never adds them twice.
- New agent guide `.agents/skills/correct/references/triage.md` (how to classify or dismiss a line, and why a triaged line must stay) and a "Correction loop" section in `docs/architecture.md`.

## After merge

none

## Risks and deviations

- Tightened the ticket before start: added the triage line of `report` (P4, with the core function `awaitingTriage`), anchored P3's grep to `<class> <count>` lines so the triage line does not trip it, and wrote down how entries from before this change are treated and that the line format stays Stage 0's contract.
- The `correct` skill's own text (`SKILL.md`, owner-merged, #302) still groups the queue with `jq`, which would list `unclassified` as a class; until #302 merges, use `trellis correct report` instead.
- Collecting this repo since 2026-11-17 still finds four false workaround comments inside `.trellis/evidence/10/review.json`; they now arrive as `unclassified` lines. #293 stops the scan of the evidence folder.

## Untested until merge

none
