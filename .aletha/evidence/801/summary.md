## Summary

Use the Angular ESLint preset to catch derived state copied by hand. It now reports effects that only write signals and component or directive change hooks that only assign fields. Each error names the first target and suggests how to derive its value instead.

## Changes

- `aletha/no-derived-state-effect` runs as an error alongside `aletha/no-unmanaged-subscribe` in `configs.angular`.
- Signal-only `effect()` callbacks point to `computed()` or, for writable state, `linkedSignal()`.
- Assignment-only `ngOnChanges` methods point to `input()` and `computed()`, including when the assignments are conditional.
- Empty bodies, separate statements doing outside work, shadowed names and type-only imports pass.

## After merge

none

## Risks and deviations

The rule checks syntax, not signal types. Other objects with `set()` or `update()` can match. A write that wraps asynchronous work, such as `total.set(await load())`, also matches. Keep the loading separate before deriving the value. The rule does not rewrite code.

The vendored plugin still lacks this rule. The `eslint-plugin-bundle` drive reports a difference on `derived.ts` as well as the existing Solid difference. The next routine promotion updates the bundle.

## Untested until merge

none
