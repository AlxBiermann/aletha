## Summary

`aletha ratchet check --files <path…>` is new: it judges only the named files against their own entries in `.aletha/baseline.json` and reports only what is above them. It is the ratchet piece of per-edit feedback (#26): an `edit` row (#621) can run it after each edit, so a function that grows past `complexity` 10 is reported at the edit that caused it, not in a red stop round. Measured on this repo, one ESLint run over one file with the ratchet config costs 0.6 to 0.9 s, about a second per edit with the bundle. Plain `ratchet check` is unchanged; this repo wires the new mode in #624.

## Changes

- `ratchet check --files <path…> --eslint-json <file>` compares the listed files' counts with their own baseline entries (a file the baseline does not list is allowed 0 of each rule), their measured values with their own recorded ones, and reports their messages without a rule id. ESLint results of other files are ignored.
- The output is `check`'s offender format with its `fix:` lines; green prints `ratchet check ok: <n> file(s) at or below the baseline`. There is no `--base` comparison and no "below it" note, since both only mean something over the whole tree.
- Every listed file must be among the files ESLint reported. A typo, a directory or a file the ESLint run left out is refused, never passed as clean, so a per-edit row cannot fail open. An absolute path through a symlinked directory (as macOS's `/var/…` from an edit hook) is resolved before it is judged.
- Refused, nothing judged: `--files` with `--base` or `--admit-new-rules`, a path not inside the working directory, a listed file ESLint did not lint, and `ratchet update --files`. A schema 1 baseline gets `check`'s notice that measured values are not judged.
- The `ratchet` driver covers the mode with the existing fixtures. `docs/architecture/ratchet.md` describes it with the measured cost, and the `ratchet` map was driven green.

## After merge

none

## Risks and deviations

- **P1 had an unusable filter.** The groomed P1 ran `vitest -t "--files"`, which vitest reads as an option and crashes on. P1 now filters by the describe name `ratchet check --files`; `ship --criteria-changed` records the change.
- **No new fixture.** The ticket's Scope allowed `fixtures/ratchet/files/**`, but the existing `two-violations.json` and `three-violations.json` already give a file that grew and one that did not.
- **The cost is one machine's.** The timings are from an Apple M4 on 2026-12-04; a slower runner pays more, mostly for starting ESLint.

## Untested until merge

none
