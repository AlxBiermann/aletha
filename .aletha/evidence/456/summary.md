## Summary

The ticket asked for the first of two slices of K-1: the maturity levels as data in `@aletha/core`, with a schema, a pure evaluation and its text. After this PR the confirmed table (levels 0 to 4, nine criteria, the demotion rule, the 30-day period) is one object in `packages/core/src/level-table.ts`, and `evaluateLevels` and `levelText` judge and render one row of `aletha metrics summary` against it. Nothing changes for a user of the CLI yet: there is no command, `aletha level` is the second slice (#458). With the confirmed table no level is reached for any row today, because level 0 holds a criterion that has no measurement.

## Changes

- `levelTable()` returns the confirmed table: four criteria read a summary column (`evidence_changes >= 1`, `evidence_share >= 0.9`, `flake_rate < 0.02`, `revert_rate <= 0.02`), five have `measure: null`.
- `parseLevelTable` refuses a wrong table with one line per problem, key path first; among others a criterion or demotion trigger that reads `tokens_per_change` (`no level criterion reads token cost (#256)`), an unknown column, level numbers out of order, a duplicate criterion id, a demotion target that is no level.
- `evaluateLevels(table, row)` reports each criterion as `met`, `open` or `not measured` with its value, each level as met or not, the reached level, and the demotion rule with its triggers.
- A level without criteria is never met: level 4 is not reached, also not when level 3 is.
- A triggered demotion rule caps the reached level at its target (2 in the confirmed table); a flake rate of exactly 2 % leaves the criterion open and does not trigger the rule.
- `levelText(evaluation, row)` renders the block the ticket shows, one line per criterion; the five unmeasured criteria read `[not measured] …: no measurement defined`.
- `docs/architecture/maturity-levels.md` records the owner's confirmation of 2026-11-25, names the data file and says per criterion which column measures it.
- The core entry exports both modules with one `export *` line each.

## After merge

none

## Risks and deviations

- The owner's open points from the grooming are not built in: a minimum sample for the levels and signals for the five unmeasured criteria. Both are a change of the table's data (a `measure` in place of a `null`) plus, for a minimum sample, the row the second slice computes; nothing in the schema or the evaluation has to change for a new measured column.
- `level.ts` computes the first day of the window with a helper of its own (three lines), and the schema writes the largest window (3660 days) a second time: both exist in `metrics-summary.ts` but are not exported, and that file is outside this ticket's Scope.
- `packages/core/src/index.ts` gets the two modules as `export *` lines ahead of #292 (which makes that the form for every module), as the existing `./skill.ts` line does; the ticket's Scope names that form for after #292.
- With the confirmed table the demotion rule never lowers the reached level: each trigger also leaves a criterion open at or below level 2 (`flake_rate > 0.02` opens level 2, `revert_rate > 0.02` opens level 3). The text can read `demotion to level 2: triggered` beside a lower reached level. That follows from the confirmed table; whether the rule should say more is a question for #23.
- `evaluateLevels` judges the row it is given, whatever its window: a row of 7 days is judged against `revert rate ≤ 2 % over 30 days` and only the first line says `7 days`. Which window the command allows is the second slice's decision (#458).
- Beyond the ticket's list the schema refuses a `name`, `text` or `unlocks` entry that is blank, has a line break or has blanks around it, so the text keeps one line per criterion (review finding).
- The last line of the text (`empty columns: …`) appears when a criterion's column is empty, as the ticket says; an empty column that only a demotion trigger reads shows in the demotion line as `not measured` and does not add that line.
- The schema runs its table-wide checks also when a field is wrong, so one defect can yield two lines (a table without levels is refused with `levels: …` and `demotion.to: 2 is no level of the table`).

## Untested until merge

- The proofs and the two test files ran on macOS only, once with a scrubbed environment (`CI=true`, no GitHub token); no Linux runner has run them. They read no files, no git and no network.
