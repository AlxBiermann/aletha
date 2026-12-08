## Summary

The ticket asked for the two dependencies Aletha's own rules outside JavaScript (#682) need, and nothing else. The workspace now installs ast-grep 0.51.3 (`pnpm exec ast-grep --version`), with its install script declined like every other dependency's, and the ESLint plugin package may import `@aletha/core` in its tests. No code changes; the PR touches only dependency files, so it waits for your merge.

## Changes

- Root `package.json` pins `@ast-grep/cli` to exactly `0.51.3` in `devDependencies` (MIT; the binary comes from one platform package per OS and CPU).
- `pnpm-workspace.yaml` declines its `postinstall` with `allowBuilds: { "@ast-grep/cli": false }`, so `pnpm install --frozen-lockfile` passes without running any dependency's install script; the binary is found at run time instead.
- `packages/eslint-plugin/package.json` gets `"@aletha/core": "workspace:*"` in `devDependencies`, so the rules ticket can move the message contract into core and the plugin's test can import it from the core entry.
- `pnpm-lock.yaml` adds `@ast-grep/cli` and its nine platform packages, and the workspace link from the plugin to core.

## After merge

- Run `pnpm install` once in each existing checkout, so its `node_modules` gets the ast-grep binary.

## Risks and deviations

- Each `ast-grep` call prints a two-line warning on stderr (`[warn] postinstall script did not run; falling back to runtime binary resolution.` and `Enable postinstall to avoid the per-invocation overhead.`), because the install script is declined on purpose; stdout is unchanged, so scripts that read the version or the findings are not affected.
- #805 and #826 also change `pnpm-lock.yaml`; whichever merges later needs its lockfile regenerated with `pnpm install` after merging `main`.

## Untested until merge

none
