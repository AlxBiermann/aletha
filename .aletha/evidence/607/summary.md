## Summary

The vendored CLI `tools/vendor/aletha.mjs` gets the frontmatter reader fix of #606: a value that is only a ` # comment` reads as empty, as in YAML and in Stage 0's skills check. The gate runs this bundle, so after the merge `skills lint`, `map lint` and `verify lint` in the gate refuse `description: # Use when asked.` like Stage 0 does, and the `skills` row swap #599 can go on.

## Changes

- `tools/vendor/aletha.mjs` rebuilt with `pnpm promote` on `main`: 1069934 → 1070305 bytes, sha256 `c94b3fdf8c6447eeaa880b12c834abcaca65919bdcb376f9cfd134e0c0de2941` → `3bbb39aba3049c8acd389e44193d20222b65242d5e3f2a702fe051544788ff77`.
- The bundle gains one commit: e004df76 (#606, PR #608), the reader change in `packages/core/src/feature-map.ts` and `feature-map-scalar.ts`. The other commit on `packages/` since the last promote, 3ecc1e7b (#402, PR #600), changes only two test files and reaches no bundle.
- `tools/vendor/eslint-plugin.mjs` is unchanged (49011 bytes, sha256 `4a4b91bf…`).

## After merge

none

## Risks and deviations

The promote guard and `tools/lib/bundle-callers.test.mjs` accept the bundle without a re-pin. A plain flow-list item with a ` # comment` (`[a, # c]`) is now refused by the gate's `map lint`; no map in this repository has one (`map lint` and `skills lint` with the new bundle are green, P4).

## Untested until merge

none
