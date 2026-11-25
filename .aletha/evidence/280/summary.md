## Summary

Twice on 2026-11-23 a reviewer caught a proof whose `--expect-output` pattern matched a line the command prints anyway (a CSV column name), so the proof would have passed with wrong numbers. Now `node tools/evidence.mjs run` prints a `warning:` line when the pattern also matches a table header or the usage text on its own, naming the run, the pattern, the line and how to fix it. It only warns: the capture, its exit code and the stored record stay exactly as before, and `rerun`, CI and the gate never show the warning.

## Changes

- `node tools/evidence.mjs run` prints one `warning: P<n>: /<pattern>/ also matches the table header at line <n> (<header>) …` or `… the usage text at line <n> …` line per finding, ending with the fix: anchor the pattern on the measured value, for example `lead_time_hours=25\.3`.
- A table header is a line of at least three comma or tab separated fields, none starting with a digit, followed by a row with as many fields of which one starts with a digit; usage text is a `usage:` line (any case) and the indented lines after it.
- Proofs that expect a non-zero exit never warn: their exit code already tells a rejection from a pass.
- The rule is a new pure module, `tools/lib/expect-output.mjs`, with its own tests.
- The feature playbook of the `work-ticket` skill (`references/feature.md`) and `docs/architecture.md` each say in one sentence that a pattern must match the measured value, and that `run` warns on these two cases.

## After merge

none

## Risks and deviations

- The header rule differs from the ticket's wording: the ticket defines a header as "a line without a digit", which misses two of the three patterns that motivated it, because their headers have column names like `lead_time_p90_hours` (#255 P2, #257 P2). Here a header is a line none of whose fields starts with a digit, followed by a row where one does. All of the ticket's proof cases still hold, and a test covers the `p90` header.
- Measured over the proofs of the 30 tickets closed by the last merges into `main` (#263, #244, #251, #252, #253, #255, #257, #226, #282, #290, #284, #289, #295, #293, #299, #303, #324, #268, #298, #258, #171, #168, #301, #285, #286, #245, #325, #314, #229, #266; 195 runs, 148 with `--expect-output`, 102 of them expecting exit 0): 3 warnings, `253/P1` (`flake_rate`), `253/P2` (`ci_flaky_runs`) and `251/P8` (`reverts_unresolved`). All three are right: each pattern is a column name of the CSV header, so the pattern proves nothing; the driver's exit code carried the claim. Over every record on `main` (524 runs with a pattern) it is the same 3, and nothing else. The reviewer-caught patterns of #255 (`lead_time_hours`, `lead_time_p90_hours`) and #257 (`ci_minutes_per_change`) would have warned on their transcripts.
- The rule cannot see other vacuous patterns, for example a word of a label line or a `Tests 1 passed` count for a test file that already existed on `main`; catching those would need running each proof a second time on the merge base, which doubles a proof's time and needs dependencies there. The ticket chose the cheap static rule.
- `SKILL.md` of the `work-ticket` skill is unchanged: it is in review in PR #340, which rewrites the step that introduces `--expect-output`, so the sentence went into `references/feature.md` instead, as the tightened ticket says.

## Untested until merge

none
