# Maturity levels

Confirmed by the owner on 2026-11-25 (#23): the levels 0 to 4 and their thresholds as this table
writes them. Derived from the PRD text; the PRD's level graphic is not in this repo.

| Level | Name     | Criteria                                                                          | Unlocks                                         |
| ----- | -------- | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| 0     | Verified | the verify skill ran end to end; first PR with evidence merged                    | –                                               |
| 1     | Guarded  | presets in baseline mode; stop gate and required checks active                    | –                                               |
| 2     | Proven   | evidence share ≥ 90 %; ≥ 1 correction class enforced as a check; flake rate < 2 % | –                                               |
| 3     | Parallel | revert rate ≤ 2 % over 30 days                                                    | auto-merge on a path allowlist, parallel agents |
| 4     | Factory  | –                                                                                 | signal automations, release fuzzing             |

## The table as data

The table is one object literal in `packages/core/src/level-table.ts`, checked by its own schema
(`parseLevelTable`) and returned by `levelTable()`. `evaluateLevels` in
`packages/core/src/level.ts` judges one row of `aletha metrics summary` against it and `levelText`
renders the result; both are pure. A different threshold is a change of one number in that data.
No check compares the data with the table above: whoever changes one changes the other by hand.

A criterion is measured by one column of [`metrics summary`](metrics.md), compared as the
row holds it (rates are fractions rounded to four decimals), or it has no measurement:

| Level | Criterion `id`              | Text                                     | Measured by             |
| ----- | --------------------------- | ---------------------------------------- | ----------------------- |
| 0     | `verify-skill-ran`          | the verify skill ran end to end          | not measured            |
| 0     | `evidence-merged`           | first PR with evidence merged            | `evidence_changes >= 1` |
| 1     | `presets-baseline`          | presets in baseline mode                 | not measured            |
| 1     | `stop-gate`                 | stop gate active                         | not measured            |
| 1     | `required-checks`           | required checks active                   | not measured            |
| 2     | `evidence-share`            | evidence share ≥ 90 %                    | `evidence_share >= 0.9` |
| 2     | `correction-class-enforced` | ≥ 1 correction class enforced as a check | not measured            |
| 2     | `flake-rate`                | flake rate < 2 %                         | `flake_rate < 0.02`     |
| 3     | `revert-rate`               | revert rate ≤ 2 % over 30 days           | `revert_rate <= 0.02`   |

- **Period:** `windowDays` is 30, the period the table states. Every value, `evidence_changes`
  included, is counted in that window.
- **Not measured:** five criteria have `measure: null`. Git and a `aletha metrics fetch` snapshot,
  the only inputs of the metrics, do not say whether a verify skill ran, which presets a repository
  lints with, which hook a harness is configured with, what the default branch requires, or which
  correction class a check enforces. Which signal stands for each is an open owner question on
  #23; until then they are reported as `not measured` and are never met. A measured criterion
  whose column is empty in the row (no snapshot, a sample below the minimum) is `not measured`
  too.
- **Reached level:** the highest level that is met together with every level below it. A level is
  met when all its criteria are met, so with the table above no level is reached today: level 0
  holds an unmeasured criterion.
- **Level 4** has no criteria. A level without criteria is never met, so level 4 is not reached,
  also not when level 3 is.
- **Token cost:** no criterion and no demotion trigger reads `tokens_per_change`; the schema
  refuses it. Cost per PR is compute only in the MVP (#256).

## Promotion, demotion, override

- **Promotion:** Aletha proposes it once all criteria hold over the stated period; the tech lead
  confirms.
- **Demotion:** back to level 2 when the revert rate over 30 days exceeds the threshold or the flake
  rate rises above 2 %. Auto-merge switches off immediately. In the data this is `demotion`:
  `to: 2` and the triggers `revert_rate > 0.02` and `flake_rate > 0.02`; one trigger that holds is
  enough, a trigger whose column is empty does not hold, and a triggered rule caps the reached
  level at 2. A flake rate of exactly 2 % leaves the criterion `flake rate < 2 %` open without
  triggering the rule.
- **Override:** admins only, recorded in the audit log, expires after 14 days. This repo records an
  override as an entry of `overrides` in `.aletha/policy.json`: `rule` (what it overrides),
  `grantedBy`, `grantedAt`, `until`, `reason` and `see` (where the procedure that replaces the rule
  is written). Both policy readers (`parsePolicy` in `core/src/policy.ts` and Stage 0's
  `tools/lib/policy.mjs`, pinned together by `fixtures/policy/cases/`) refuse an entry without
  `until`, one that ends on or before `grantedAt`, and one that ends more than 14 days after it. No
  check fails once `until` has passed: a verdict that depends on the date would turn the same
  commit red with the calendar; a ticket removes the entry. `autoMerge.override` predates the list
  and does not expire ([This repo vs. the product](this-repo.md)).
- **Scope:** the level applies per repo. Protected paths stay with humans at every level.
