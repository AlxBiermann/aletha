## Summary

Promote the CLI and ESLint plugin bundles so the readers that judge this repository accept advisory calls in `usage.jsonl` before any command starts writing them. After the merge, `ship`'s `usage record --allow-none` imports staged advisory calls once, and `evidence summary`, `evidence check` and `metrics changes` read files that mix harness sessions and advisory calls. Nothing writes advisory calls yet: no model is enabled, and policy, gates, hooks, workflows and the bundle's callers are unchanged.

## Changes

- Rebuild `tools/vendor/aletha.mjs` and `tools/vendor/eslint-plugin.mjs` with `pnpm promote` from the sources on `main` at 4707cdaa. The reviewed source delta covers every change since the last promote, 19ce1ea5 (#1071). The batch landed first; this PR promotes it once, with no promote per ticket.
- Advisory usage, the reason for this promote: the mixed usage file and its validation (#1124), distinct calls counted once in token reports (#1125), staged calls imported once by `usage record` (#1126), and per-dispatch usage from the decision client (#1127).
- Decision models, with no model enabled: the provider in the product policy (#1073), System One questions and answers (#1074), Noul and Choice interpretation (#1076), the isolated `decide` client (#1078) and `aletha decide doctor` (#1079).
- Corrections: the `correct suggest` shortlist, Choice order check, `--note` advice and offline replay (#1103, #1104, #1105, #1106). Screening: untagged comment text (#1129), review text in an explicit screening snapshot (#1130), and one text-only screening batch per commit or pull request (#1131). Local-task review records with `aletha review hash|check` (#938).
- Evidence audit, which changes no verdict: question bounds (#1108), opted-in, scanned proof text from one immutable commit (#1109), and `aletha evidence audit [<issue>]`, which flags doubtful proofs (#1110). V-1 on Python: the `python-web` fixture's generated verify skill (#818).
- Ratchet and init: the config-only upgrade proposal, preapproved check and owner-reviewed update (#1057, #1058, #1059, #1060), the Java Checkstyle preset (#828), Angular and Vue presets in `aletha init` and the ratchet (#805, #817, #826, #829), and `baseline_violations` in `metrics summary` (#885).
- Refactors with unchanged behaviour: G-3 baseline reductions (#1013, #1015, #1019, #1020, #1021, #1022, #1025, #1026) and maintenance-free scratch Git in tests (#1006). The ESLint plugin bundle gains the Angular template handling of `no-comments` (#805). The re-driven `eslint-plugin-bundle` map still produces identical messages.
- New test `tools/lib/advisory-usage.test.mjs`. Using scratch repositories, it runs Stage 0's `readBundle` and the promoted CLI against legacy, mixed and rejected usage files. It also runs the real `usage record --allow-none` twice and then `metrics changes` on the merged result. Against the previous bundle, 9 of its 10 tests fail.

## After merge

none

## Risks and deviations

- CI judges this PR with the previous bundle on `main`. That bundle rejects advisory lines, so this PR's own `usage.jsonl` holds harness sessions only, if any. All advisory data in the tests is synthetic and lives in temporary repositories.
- `tools/` may not import product code, so the test writes staged calls itself. It uses the file layout from `docs/architecture/usage.md` and the binding digest computed by the product's `bindingOf` (`packages/cli/src/usage/advisory.ts`). If either changes, this test fails until it is updated.
- Review noted older drift in `docs/architecture/promote.md`: its allow-list paragraph omits `review check` and `hook start`, both already allowed in `tools/lib/bundle-callers.test.mjs`. That file is outside this ticket's Scope and was left unchanged.
- This is the first promote that brings `node:vm` into the CLI bundle (`audit-scan.ts`: a fixed script, run with a 100 ms limit in an empty context), along with a new `git` spawn with a cleaned environment (`audit-git.ts`). The promote code guard cannot see either, so the source review checked them by hand. Both are reached only through `evidence audit` (#1109, #1110). That command is not on the bundle-caller allow-list and skips itself under the gate, proof runs and CI.
- If product sources merge before this PR does, the bundle goes stale (#903). The agent then merges `main`, promotes again, refreshes the review and proofs, and ships again.

## Untested until merge

The first real advisory call that `ship` imports on this repository. Until a producer is enabled, only the synthetic scratch cases exercise that import.
