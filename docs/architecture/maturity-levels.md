# Maturity levels

Assumed, confirm in K-1. Derived from the PRD text; the PRD's level graphic is not in this repo.

| Level | Name     | Criteria                                                                          | Unlocks                                         |
| ----- | -------- | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| 0     | Verified | the verify skill ran end to end; first PR with evidence merged                    | –                                               |
| 1     | Guarded  | presets in baseline mode; stop gate and required checks active                    | –                                               |
| 2     | Proven   | evidence share ≥ 90 %; ≥ 1 correction class enforced as a check; flake rate < 2 % | –                                               |
| 3     | Parallel | revert rate ≤ 2 % over 30 days                                                    | auto-merge on a path allowlist, parallel agents |
| 4     | Factory  | –                                                                                 | signal automations, release fuzzing             |

- **Promotion:** Trellis proposes it once all criteria hold over the stated period; the tech lead
  confirms.
- **Demotion:** back to level 2 when the revert rate over 30 days exceeds the threshold or the flake
  rate rises above 2 %. Auto-merge switches off immediately.
- **Override:** admins only, recorded in the audit log, expires after 14 days. This repo records an
  override as an entry of `overrides` in `.trellis/policy.json`: `rule` (what it overrides),
  `grantedBy`, `grantedAt`, `until`, `reason` and `see` (where the procedure that replaces the rule
  is written). Both policy readers (`parsePolicy` in `core/src/policy.ts` and Stage 0's
  `tools/lib/policy.mjs`, pinned together by `fixtures/policy/cases/`) refuse an entry without
  `until`, one that ends on or before `grantedAt`, and one that ends more than 14 days after it. No
  check fails once `until` has passed: a verdict that depends on the date would turn the same
  commit red with the calendar; a ticket removes the entry. `autoMerge.override` predates the list
  and does not expire ([This repo vs. the product](this-repo.md)).
- **Scope:** the level applies per repo. Protected paths stay with humans at every level.
