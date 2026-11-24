## Summary

The ticket asked to write down your decision of 2026-11-23: while GitHub Actions has no minutes (until 2026-12-01), PRs merge through your admin bypass after a local stand-in for the required checks. The policy now has a list `overrides` of dated overrides, each with what it overrides, who granted it, when, until when, why and where the procedure is written; both policy readers refuse an entry without an end date, one that ends on or before its start, and one longer than 14 days (the PRD's limit). `.trellis/policy.json` holds this override as its first entry, and `docs/architecture.md` explains why the history shows merges with failed checks, what replaced the checks, what was not covered and how the override ends.

## Changes

- `.trellis/policy.json`: new `overrides` entry, granted by `AlxBiermann` on 2026-11-23, `until` 2026-12-01, for the required checks `gate`, `gate-exec` and `workflow-lint`, auto-merge and the `main-red` issue; `autoMerge.override` stays as it is.
- `@trellis/core` `parsePolicy` and Stage 0's `tools/lib/policy.mjs` accept the optional `overrides` list and refuse an entry that is not an object, misses or empties a field, has an impossible date, has no `until` (naming its index, as in `overrides.0.until`), ends on or before `grantedAt`, or ends more than 14 days after it; thirteen shared cases in `fixtures/policy/cases/` pin both readers to the same verdicts.
- No check fails when an entry's `until` has passed: a date-dependent verdict would turn the same commit red with the calendar, and this override ends on the first green CI run after 2026-12-01, not on the date. Ticket #362 removes the entry then.
- `docs/architecture.md`: new bullet "Actions out of minutes" under "This repo vs. the product" (the incident with its measured numbers, the per-PR procedure as the local script runs it, what it does not cover, how it ends), a pointer from "Required checks" in "Gate architecture", and the format of an override under "Maturity levels".
- The feature maps `policy-check`, `evidence`, `gate-codeowners` and `gate-protected-paths` (they cover the policy schema) are updated and their features driven again.

## After merge

none

## Risks and deviations

- `.trellis/policy.json` and `tools/lib/policy.mjs` are protected, so this PR waits for your merge, by the same bypass it records.
- The vendored bundle `tools/vendor/trellis.mjs` still holds the old schema until the next promote: it ignores the `overrides` key (zod drops unknown keys) instead of checking it, so the gate checks that read the policy through it stay green. `node packages/cli/src/bin.ts policy check` and Stage 0 check the entry now.
- The ticket was tightened before start: the shape of the entry, the 14-day limit and the decision against an expiry check are written into its Goal; P3 names its three test files; P6 (the CLI names `overrides.0.until`) is new; Scope names the four feature maps and the shared case folder instead of `tools/lib/policy.test.mjs`, which needed no change.
- The procedure is described from the script the orchestrator runs, which is not in the repository and was not reviewed; the docs describe its steps without pointing at it, and #363 proposes it as a tool under `tools/ci/`.
- The four PRs merged by bypass so far (#355, #360, #359, #358) were merged on 2026-11-24 between 09:42:01Z and 09:42:16Z, the morning after the verification comments of 2026-11-23 around 20:15Z; the docs give these measured times.

## Untested until merge

- Every test and proof ran on macOS with the tokens removed, not on the Linux runner of `gate-exec`, which starts no job until 2026-12-01; a difference between the two (file system, installed tools) shows only in the first CI run after that date.
