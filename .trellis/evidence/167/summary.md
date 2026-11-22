## Summary

Until now `trellis ratchet check` told an agent only that a file has more violations of a rule than the baseline allows (`src/c.ts: prefer-const 1 > 0 allowed`), never the ESLint message that says what to fix. Now `check`, and `update` when it refuses, print the ESLint messages of that rule in that file right under each such line, with the file's repo path, line and column. This repo's own `pnpm gate` output does not change with this PR: its `ratchet` check runs the promoted bundle under `tools/vendor/`, which was not re-promoted; the messages reach the gate with the next promote PR.

## Changes

- Under each `<file>: <rule> <n> > <m> allowed` line come up to five lines `  <file>:<line>:<column> <message>`, sorted by line, then column (equal positions keep ESLint's order), then `  … <n> more` when there are more. Example: `src/c.ts: prefer-const 1 > 0 allowed` followed by `  src/c.ts:2:5 'total' is never reassigned. Use 'const' instead.`
- All messages of that rule in that file are listed, not only as many as exceed the baseline: ESLint cannot tell the new violations from the ones the baseline allows. The feature map says so.
- The path is the repo-relative one the baseline stores, also when ESLint wrote an absolute path; a message without a column shows path and line, one without a line the path alone. Each message stays one line: line breaks become one space, colour codes and other control characters are dropped; trellis adds no colour.
- A passing check, the summary and `fix:` lines, the exit codes and the `--base` comparison are unchanged.
- A committed fixture baseline `fixtures/ratchet/baseline-two.json` lets the check run from the repo root without writing anything.
- The ratchet driver now checks the message line in its rejecting `check` and `update` cases, the exact `ratchet ok` output in its accepting case, and the five-message cap with `… 2 more`.

## After merge

none

## Risks and deviations

- Before `start` I tightened the ticket at the orchestrator's request: the driver now drives the rejecting and accepting cases and the cap, and is in Scope.
- Grouping and formatting of the messages live in `packages/cli/src/ratchet/messages.ts`; `core` is unchanged because its parsed ESLint messages already carry rule, text, line and column.
- A message listed under an offender may be one the baseline already allowed; with `no-unused-vars 2 > 1 allowed` both messages appear and the agent has to find the new one.
- A message without a rule id that has a column but no line used to print `<file>:<column>`, which read as a line number; it now prints the path alone, like the new message lines. Other rule-less lines are unchanged.
- Outside the ticket's Scope, one line rides along in `.trellis/corrections.jsonl` (allowed by the `correct` skill): the test check failed twice in a row on this branch with unrelated tests timing out after 5 s while five agents loaded the machine (load average near 40).

## Untested until merge

none
