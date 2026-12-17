## Summary

`aletha init` now names `eslint-plugin-aletha` at the running CLI's version when it tells you what to install. If your root `package.json` lists an older plugin, it asks you to update it so ESLint can load the presets in the generated config.

## Changes

- Follow the next step to install `eslint-plugin-aletha@<CLI version>` alongside ESLint and, for TypeScript, `typescript-eslint`.
- An older declaration in `devDependencies` or `dependencies` gets an explicit update step, even if the baseline already exists. `init` still leaves the manifest and lockfile alone.

## After merge

none

## Risks and deviations

The comparison uses declared versions, including the lower bound of simple `^` and `~` ranges. It does not resolve tags, workspace references or lockfiles.

This ticket covers `aletha init` only. `aletha update` can still refresh the config without prompting for a matching plugin. The overview in `docs/architecture/init.md` omits the version and the update step; `docs/architecture/init-gate.md` describes both. The next steps reread the manifest because the setup inputs do not retain dependency versions.

## Untested until merge

none
