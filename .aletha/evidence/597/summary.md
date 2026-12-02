## Summary

Ticket #597 promotes the CLI bundle `tools/vendor/aletha.mjs` so it carries #594's frontmatter reader (PR #596): `skills lint`, `map lint` and `verify lint` refuse a value that starts with a YAML indicator, and `skills lint` refuses a flow list such as `license: [a, b]`. The gate rows that run the bundle (`feature-map`, `map-drift`, `codeowners` and `corrections`, the last two since PR #595) stay green on `main`'s tree with the new bundle as judge. After this merges, the `skills` row swap (#593's item 3) can be worked.

## Changes

- `tools/vendor/aletha.mjs` rebuilt by `pnpm promote` on `main` at `59d1c035`: 1069029 bytes, sha256 `d4ae13ef76c392de36ccbee9a927325737f877013e046d06b20a6806a6ada1de` before; 1069934 bytes, sha256 `c94b3fdf8c6447eeaa880b12c834abcaca65919bdcb376f9cfd134e0c0de2941` after (rolldown 1.2.19).
- The bundle gains two commits: `779b5ae0` (#594, PR #596), through `packages/core/src/feature-map-scalar.ts`, `feature-map.ts` and `skill.ts`; and `59d1c035` (#593, PR #595), whose only bundled change is the reworded doc comment of `packages/cli/src/correct/check.ts` (no behaviour change; the rest of its `packages/` change is tests). The other commits since the last promote (`eac7062a`, #584) that touch `packages/` do not reach it: `f16d5d97` (#392) changes tests and a comment in an interface of `gate-config.ts`, which the bundler drops; `51ecb674` (#393), `9fd26e6f` (#394) and `7d964a37` (#395) change only `packages/cli/src/gate/run.test.ts`.
- `tools/vendor/eslint-plugin.mjs` is unchanged (49011 bytes, sha256 `4a4b91bf58709036f9b51a54db8ab29585adb1913ae81d7d09f9e3c00fcf1d7b`).

## After merge

- In the next pull request's run of the workflow `gate`, job `gate`, step `Gate, static phase`, expect `✔ feature-map` and `✔ map-drift` as before, now printed by the new bundle; a feature map or `SKILL.md` frontmatter value that starts with a YAML indicator (for example `[`, `{`, `&`, `*`, `!`, `|`, `>`, `%`, `@`, a backtick, or `- `, `? `, `: `) is now refused there unless quoted.

## Risks and deviations

- The new bundle refuses values the old one accepted. Checked over this repository: `map lint`, `verify lint` and `skills lint` print the same as with `main`'s bundle in 43 runs, 19 of them refusing with both bundles alike (14 invalid case folders under `fixtures/skills/cases/invalid/`, plus the verify-skill template and its fixture, and `verify lint .agents/skills/verify-aletha`, which has no `verify drive --record` run records), and only #594's two case folders `fixtures/skills/cases/invalid/frontmatter--indicator*` change: accepted before, refused now with 21 findings (P5).
- PR #595's tree was also checked locally before it merged, not stored as a proof: judge = this branch merged with #595's head `bb5688b8`, `node base/tools/gate/launch.mjs --phase static --only codeowners,corrections,feature-map,map-drift --root pr` printed `✔` for all four rows and `gate: GREEN`; the lint comparison of P5 was identical over that tree as well. Since #595 merged first, P3 now runs those four rows over `main`'s tree, and the bundle was promoted again after merging `main` to carry #595's doc comment.
- The P3 and P5 proofs read `main`'s former bundle with `git show 779b5ae0:tools/vendor/aletha.mjs`, so they need that commit in the checkout (CI's `gate-exec` checks out with full history).

## Untested until merge

- The required job `gate` judges this pull request with `main`'s old bundle; the new bundle judges only the pull requests after it (P3 runs that layout locally).
