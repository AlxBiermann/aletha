## Summary

The ratchet counts lint violations per file and rule, but reads only ESLint's JSON report. Linters
of other languages (ruff, golangci-lint, clippy, PMD, SpotBugs, Checkstyle, Psalm, PHPStan) write
SARIF 2.1.0. This change adds the parser in `@aletha/core` that turns a SARIF log into the same
per-file violations; nothing calls it yet. The CLI flag `aletha ratchet --sarif` follows in #695.

## Changes

- `parseSarifResults(log)` returns one entry per file, each violation with the rule id
  `<tool>/<rule>` (for example `ruff/C901`), so two tools' rules never collide with each other or
  with ESLint's.
- The rule id comes from `ruleId`, `rule.id` or an index into the tool's rule list, in that order;
  a result naming no rule becomes a message without a rule id, which no baseline allows (as with
  ESLint). An index of `-1`, SARIF's default, means no index.
- File paths come from relative and `file:` URIs (RFC 3986 resolution against an absolute base),
  chained `uriBaseId`s and artifact indexes, percent-decoded and without query or fragment; line
  and column from the region.
- Results of kind `pass` and `notApplicable` are no violations; every other result counts as often
  as its `occurrenceCount` says (at most 1,000,000 violations per log), a suppressed one too, so a
  suppression in the source cannot get around the ratchet.
- An unusable log is refused with one line per problem naming its key path: wrong version, no
  runs, a run without a tool name or without results, a run whose tool did not finish
  (`executionSuccessful: false`), a result without a file location, an unknown or cyclic
  `uriBaseId`, an index out of range, a rule index into a tool extension, more occurrences than
  one log may hold, a URI that is no local file.

## After merge

none

## Risks and deviations

- Measured values (the sizes the schema 2 baseline records for ESLint's threshold rules) are not
  read from SARIF: SARIF rules are only counted, as the ticket says.
- A `file:` URI with a Windows drive letter becomes `C:/…`. On Linux and macOS that is no
  absolute path, so the CLI must refuse it instead of reading it as a path inside the repository;
  #695's goal and its criterion P3 now say so.
- `baseline.ts` now exports its issue formatter (`keyPath`, `parseWith`) for the parser; both
  refusals keep the same line format. The feature map `ratchet` covers that file and was driven
  again.

## Untested until merge

none
