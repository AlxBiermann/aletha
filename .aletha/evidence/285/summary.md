## Summary

The ticket asked for the import half of G-1's Electron process boundaries as a dependency-cruiser preset. `@trellis/core` now exports `electronBoundaries({ main, preload, renderer, shared })`: given where an app keeps its main, preload, renderer and (optionally) shared code, it returns plain dependency-cruiser rules that fail the build when code crosses a process boundary by import. Every rule's message names the Electron documentation page it comes from and the fix (usually: do the work in the main process behind `ipcMain.handle` and reach it through `contextBridge`). This repo has no Electron code, so the preset is proven on new fixtures and on the Electron reference app; nothing in this repo's own checks changes.

## Changes

- New `electronBoundaries` in `@trellis/core` with nine rules: the renderer imports no Node.js module, no `electron`, no main-process and no preload code; the preload imports no Node.js module and no main-process code; main imports no renderer code; shared code (when a `shared` folder is given) imports no Node.js module and no process's code.
- The app's layout is a required parameter (no default); a missing, empty, broken or unknown pattern stops with an error naming the key, for example `renderer: expected a regular expression (a string)`.
- Imports that TypeScript removes (`import type`) do not count as a crossing, and a config that treats `electron` as a built-in module (as dependency-cruiser's docs suggest for Electron) gets the same verdicts.
- `core` still depends on nothing but `zod`: it declares the rule shape it returns; I checked by hand with `tsc` that the shape fits dependency-cruiser 18's own config type.
- New fixtures under `fixtures/depcruise-electron/`: a well-layered app that passes, an app with exactly one crossing per rule that fails with all nine, and a config for the Electron reference app, which passes as it is and fails with the matching rule when (in a temp copy) its preload requires `main.js` or its page script imports `node:fs`.
- New `verify-trellis` driver and feature map `depcruise-electron-preset`; `docs/architecture.md` explains under the module map where dependency-cruiser presets live and what a consumer adds to its `.dependency-cruiser.cjs`.

## After merge

none

## Risks and deviations

- Before starting I tightened the ticket: four rules more than the first draft (`electron-preload-no-node`, `electron-main-no-renderer` and the two shared-code rules, with an optional `shared` pattern), a source URL in every rule's message, the reference app's renderer as `renderer.js` (it is no longer inline in `index.html`), and the correct path of dependency-cruiser's binary.
- `electron-preload-no-node` assumes a sandboxed preload, Electron's default since version 20; an app that turns the sandbox off for its preload would see this rule fire on purpose.
- While `electron` is not installed, dependency-cruiser cannot tell that `import type … from "electron"` is type-only, so the renderer rule reports it; run dependency-cruiser after installing the app's dependencies (or count `electron` as built in). The driver shows both cases.
- A consumer outside this repo cannot install `@trellis/core` yet: it is private and ships TypeScript sources. The documented use in `.dependency-cruiser.cjs` works once the package is published (#30, "Publishable build and npm name"); here the fixture configs import the sources by relative path.
- The P7 proof is `pnpm gate --phase static`, as the criterion says.

## Untested until merge

none
