## Summary

Ticket #597 promotes the CLI bundle `tools/vendor/aletha.mjs` so it carries #594's frontmatter reader (PR #596): `skills lint`, `map lint` and `verify lint` refuse a value that starts with a YAML indicator, and `skills lint` refuses a flow list such as `license: [a, b]`. The gate rows that run the bundle (`feature-map`, `map-drift`, and `codeowners`, `corrections` once PR #595 merges) stay green on `main`'s tree and on PR #595's tree with the new bundle as judge. After this merges, the `skills` row swap (#593's item 3) can be worked.

## Changes

- `tools/vendor/aletha.mjs` rebuilt by `pnpm promote`: 1069029 bytes, sha256 `d4ae13ef76c392de36ccbee9a927325737f877013e046d06b20a6806a6ada1de` before; 1069923 bytes, sha256 `92a7790ab5a66ad9bf879a33efd15c69b987552af6754ae15051e9a4f47ef10b` after (rolldown 1.2.19).
- The bundle gains one commit: `779b5ae0` (#594, PR #596), through `packages/core/src/feature-map-scalar.ts`, `feature-map.ts` and `skill.ts`. The other commits since the last promote (`eac7062a`, #584) that touch `packages/` do not reach it: `f16d5d97` (#392) changes tests and a comment in an interface of `gate-config.ts`, which the bundler drops; `51ecb674` (#393), `9fd26e6f` (#394) and `7d964a37` (#395) change only `packages/cli/src/gate/run.test.ts`.
- `tools/vendor/eslint-plugin.mjs` is unchanged (49011 bytes, sha256 `4a4b91bf58709036f9b51a54db8ab29585adb1913ae81d7d09f9e3c00fcf1d7b`).

## After merge

- In the next pull request's run of the workflow `gate`, job `gate`, step `Gate, static phase`, expect `✔ feature-map` and `✔ map-drift` as before, now printed by the new bundle; a feature map or `SKILL.md` frontmatter value that starts with a YAML indicator (for example `[`, `{`, `&`, `*`, `!`, `|`, `>`, `%`, `@`, a backtick, or `- `, `? `, `: `) is now refused there unless quoted.

## Risks and deviations

- The new bundle refuses values the old one accepted. Checked over this repository: `map lint`, `verify lint` and `skills lint` print the same as with `main`'s bundle in 43 runs, 19 of them refusing with both bundles alike (14 invalid case folders under `fixtures/skills/cases/invalid/`, plus the verify-skill template and its fixture, and `verify lint .agents/skills/verify-aletha`, which has no `verify drive --record` run records), and only #594's two case folders `fixtures/skills/cases/invalid/frontmatter--indicator*` change: accepted before, refused now with 21 findings (P5).
- PR #595's tree was checked locally, not stored as a proof (its head is unreachable on CI once it merges): judge = this branch merged with #595's head `bb5688b8`, `node base/tools/gate/launch.mjs --phase static --only codeowners,corrections,feature-map,map-drift --root pr` printed `✔` for all four rows and `gate: GREEN` with `pr/` = #595's head and with `pr/` = this branch merged with #595; the lint comparison of P5 was identical over both trees as well.
- PR #595 changes a doc comment in `packages/cli/src/correct/check.ts` that the bundle keeps, so whichever of the two merges second leaves `pnpm promote --check` out of date: if #595 merges first, this branch needs `pnpm promote` again (P1 fails until then); if this merges first, the next promote carries #595's comment (no behaviour change).
- The P3 and P5 proofs read `main`'s former bundle with `git show 779b5ae0:tools/vendor/aletha.mjs`, so they need that commit in the checkout (CI's `gate-exec` checks out with full history).

## Untested until merge

- The required job `gate` judges this pull request with `main`'s old bundle; the new bundle judges only the pull requests after it (P3 runs that layout locally).
