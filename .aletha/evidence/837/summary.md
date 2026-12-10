## Summary

The ticket asked that `aletha init` give a Solid repository (one with `solid-js`, SolidStart's included) the `solid` lint preset from #834. Now `eslint.config.ratchet.mjs` in such a repository spreads `aletha.configs.solid.rules` on top of `node`, so the ratchet counts `aletha/no-derived-create-effect` in the first baseline and is red on a new derived `createEffect`. Solid's components are `.jsx` and `.tsx` files the ratchet already judges, so no new file type, parser or dev dependency: the next steps stay those of a React repository.

## Changes

- `presetsForStack("solid")` returns `["solid"]`; `ratchetEslintConfig` accepts the `solid` preset and names it among the known ones when it refuses another.
- A real-run test plans a temp Solid repository: the baseline counts one derived `createEffect` in `src/App.jsx`, and a second one turns `ratchet` red naming that file.
- `docs/architecture/init-gate.md` and `docs/architecture/stack-packs.md` ("Framework presets (G-7)") describe the mapping.

## After merge

none

## Risks and deviations

- The published `eslint-plugin-aletha` 0.1.0 has no `configs.solid`. A repository that runs an `init` with this change and installs plugin 0.1.0 gets a ratchet config ESLint cannot load, so its `ratchet` row is red until the plugin release that ships with this change is installed. The published `aletha` 0.1.0 does not contain this change, so an adopter on the current release gets no `solid` preset at all: their Solid repository gets `node` alone, as before.
- Stack detection takes the first matching stack (#833), so a Vite+React repository that also lists `solid-js` is detected as `solid` and gets the `solid` preset instead of `react`; #1000 applies every matching stack's presets.
- `init`'s next steps install `eslint-plugin-aletha` without pinning the CLI's version (as for React and Electron), so a repository with an older plugin locked cannot load the config; #1001 pins the plugin to the CLI's version.
- The SolidJS reference fixture (#841) is not on `main` yet, so the real run uses a temp repository instead of a copy of the fixture; #842 adds the fixture's gate.

## Untested until merge

- The ratchet config against a published plugin that has `configs.solid` (none exists yet); the tests use the plugin's sources.
