## Summary

The ratchet counts lint violations per file and rule, but reads only ESLint's JSON report. Linters
of other languages (ruff, golangci-lint, clippy, PMD, SpotBugs, Checkstyle, Psalm, PHPStan) write
SARIF 2.1.0. This change adds the parser in `@aletha/core` that turns a SARIF log into the same
per-file violations; nothing calls it yet. The CLI flag `aletha ratchet --sarif` follows in #695.

## Changes

- `parseSarifResults(log)` returns one entry per file, each violation with the rule id
  `<tool>/<rule>` (for example `ruff/C901`), so two tools' rules never collide with each other or
  with ESLint's.
- The rule id comes from `ruleId`, `rule.id` or an index into the tool's rule list; a result naming
  no rule becomes a message without a rule id, which no baseline allows (as with ESLint).
- File paths come from relative and `file:` URIs, chained `uriBaseId`s and artifact indexes,
  percent-decoded; line and column from the region.
- Results of kind `pass` and `notApplicable` are no violations; every other result counts, a
  suppressed one too, so a suppression in the source cannot get around the ratchet.
- An unusable log is refused with one line per problem naming its key path: wrong version, no
  runs, a run without a tool name or without results, a result without a file location, an
  unknown or cyclic `uriBaseId`, an index out of range, a URI that is no file.

## After merge

none

## Risks and deviations

- Measured values (the sizes the schema 2 baseline records for ESLint's threshold rules) are not
  read from SARIF: SARIF rules are only counted, as the ticket says.
- `baseline.ts` now exports its issue formatter (`keyPath`, `parseWith`) for the parser; both
  refusals keep the same line format. The feature map `ratchet` covers that file and was driven
  again.

## Untested until merge

none
