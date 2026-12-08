## Summary

`aletha ratchet` could judge only ESLint's JSON report. Now `aletha ratchet check` and
`aletha ratchet update` also take SARIF 2.1.0 logs with `--sarif <file…>`, the format ruff,
golangci-lint, clippy, PMD, SpotBugs, Checkstyle, Psalm and PHPStan write. A repository can keep
the lint violations of its Python, Go, Rust, Java or PHP code in the same baseline that may only
shrink, next to or instead of ESLint's.

## Changes

- `--sarif <file…>` on `check`, `update` and `update --init`; `--eslint-json` is no longer
  required, but one of the two is (otherwise a usage error naming both, exit 1).
- All inputs go into one baseline. SARIF rules are named `<tool>/<rule>` (`ruff/C901`), distinct
  from ESLint's core rules and from other tools; a file two inputs report adds up. The same log
  named twice is refused, since it would count twice.
- A log that cannot be read is refused as `sarif invalid: <file>` with its problems below, and
  nothing is written; a path outside the working directory is refused too, a Windows drive-letter
  path (`C:/…`) included.
- A SARIF result without a rule id is refused like ESLint's, with a fix line that points to the
  tool's configuration.
- `--base`, `--admit-new-rules` and `--measure` work as before: a tool added to the ratchet brings
  new rules, which enter the baseline only with `--admit-new-rules`.
- `check --files` (the per-edit check) refuses `--sarif`: a SARIF log lists only files with
  findings, so a file the tool never looked at would pass as clean.

## After merge

none

## Risks and deviations

- `aletha init` still sets up only ESLint; a repository adds a SARIF tool to its ratchet row by
  hand until #678 and the stack packs write it.
- SARIF rules are only counted: their sizes are not recorded, so an existing violation of a
  SARIF rule can grow without the count changing.
- An ESLint plugin rule (`react/jsx-key`) has the same shape as a SARIF rule: a SARIF tool named
  like a plugin the repository uses would share its counts. None of the usual tools (ruff,
  golangci-lint, clippy, PMD, SpotBugs, Checkstyle, Psalm, PHPStan) is named like a common plugin;
  the docs say not to give a tool such a name.
- Every input the baseline was built from must be passed on every run; leaving one out makes
  `check` pass for its files and lets `update` drop their entries (stricter, never looser). The
  feature map says so.
- `ratchet ok:` counts as linted the files an input names; a SARIF log names only files with
  findings, so the number is lower than the files the tool looked at.

## Untested until merge

none
