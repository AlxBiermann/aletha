## Summary

The ticket asked for the format of a ticket's rounds file, `.aletha/evidence/<N>/rounds.jsonl`, the first step of the break rate (#612): one JSON line per gated stop of a session and per red gate run before a push. A bundle folder may now hold that file, and every `aletha evidence` command refuses a bundle whose rounds file has a bad line, naming the line, as it already does for `usage.jsonl`. Nothing writes or reads the file yet: recording comes with #865 and #866, the metrics with #864 and #868.

## Changes

- New `packages/core/src/evidence-rounds.ts`: a stop line (`source: "stop"`, `session`, `verdict` green, red or handoff, `red` check ids) and a pre-push line (`source: "pre-push"`, `red` not empty), each strict: an unknown key, another `source`, a green stop with red checks or a pre-push line without red checks is refused.
- `roundsLine` writes a validated line, `parseRoundsFile` returns every line in file order or throws `RoundsFileError` naming each bad line by number, and `roundsFileIssues` prefixes those problems with the file's path.
- The bundle folder admits `rounds.jsonl`; the stray-entry message lists it after `usage.jsonl`.
- `readBundle` (used by `aletha evidence run`, `rerun`, `check`, `summary`) refuses a bundle with a broken `rounds.jsonl`, each problem as `.aletha/evidence/<N>/rounds.jsonl: line <n>: …`.
- New `docs/architecture/break-rate.md` (indexed in `docs/architecture.md`): why, the file, and the decisions posted on #612 (a file of its own, always in the bundle, under-reporting accepted). The `evidence` feature map names the file.

## After merge

none

## Risks and deviations

- The Stage 0 reader `tools/lib/evidence-bundle.mjs` (protected) does not admit `rounds.jsonl` yet, so in this repo a bundle holding one would fail `gate:evidence`; nothing writes the file before this repo's own recording ticket (#870) changes that.

## Untested until merge

none
