---
covers:
  - "packages/core/src/electron-boundaries*"
  - "fixtures/depcruise-electron/**"
last_verified: 2026-11-23
status: verified
---

# depcruise-electron-preset

## Sub-features

- `electronBoundaries({ main, preload, renderer, shared })` of `@trellis/core`
  (`packages/core/src/electron-boundaries.ts`, exported from the package entry) returns plain
  dependency-cruiser `forbidden` rules that a consumer spreads into its own config. `core` imports
  nothing from dependency-cruiser (`core-only-zod`): it declares the rule type it returns,
  `ElectronBoundaryRule` (`name`, `severity: "error"`, `comment`, `from.path`, and `to` with
  either `path` or `dependencyTypes: ["core"]` plus `pathNot`, always with `dependencyTypesNot`).
  It was checked by hand with `tsc` against dependency-cruiser 18.7's `IConfiguration`; no test
  pins that, since `core` tests may import only zod and vitest.
- The layout is the parameter, never a default: `main`, `preload` and `renderer` are required
  regular expressions over the paths dependency-cruiser reports (relative to where it runs);
  `shared` is optional and adds the two shared-code rules. Each call returns fresh objects.
- Every rule leaves out the imports TypeScript erases (`dependencyTypesNot`: `type-only`,
  `type-import`, `pre-compilation-only`), which dependency-cruiser sees with
  `tsPreCompilationDeps`: `import type { AppApi } from "../preload/api"` in the renderer passes.
- The Node.js rules (`dependencyTypes: ["core"]`) leave out Electron's modules (`pathNot`), so a
  config that counts `electron` as built in (`options.builtInModules.add`, as dependency-cruiser's
  documentation suggests for Electron code) gets the same verdicts: the preload may still require
  `electron`, and a renderer import of `electron` is one `electron-renderer-no-electron`.
- Rules, in order, each with a comment that says why, names its source in Electron's
  documentation and its fix after `. Fix: `:
  - `electron-renderer-no-node`: renderer to Node built-ins (security checklist 4, process
    sandboxing).
  - `electron-renderer-no-electron`: renderer to `electron` (and its subpaths) or
    `@electron/remote`, unresolved or resolved under any `node_modules`, so it holds without the
    app's dependencies installed (security checklist 3, context isolation).
  - `electron-renderer-no-main`: renderer to main (process model, the renderer process).
  - `electron-renderer-no-preload`: renderer to preload (context isolation: `contextBridge`).
  - `electron-preload-no-node`: preload to Node built-ins (sandbox, preload scripts).
  - `electron-preload-no-main`: preload to main or `electron/main` (sandbox, preload scripts).
  - `electron-main-no-renderer`: main to renderer (process model, the renderer process).
  - `electron-shared-no-node` and `electron-shared-no-process-code`, only with `shared`: shared
    code to Node built-ins, or to `electron`, `@electron/remote`, main, preload or renderer.
    Imports into shared code are allowed from every role.
- The fix for anything the page needs from Node.js, Electron or the main process: do the work in
  the main process behind `ipcMain.handle` and call it through the API the preload script exposes
  with `contextBridge.exposeInMainWorld`.
- A missing, empty or non-compiling pattern, or an unknown key, throws `ElectronBoundariesError`
  with one `key: message` line per problem (`renderer: expected a regular expression (a string)`,
  `main: must not be empty`, `preload: is not a valid regular expression`,
  `render: unknown key; expected main, preload, renderer, shared`); a layout that is no object
  gives `(root): expected an object with the keys main, preload, renderer and optionally shared`.

## How to get to it (user POV)

A consumer's dependency-cruiser config imports the preset and spreads it into `forbidden`. The
fixture config `fixtures/depcruise-electron/app.config.mjs` is that consumer for an
electron-vite style layout:

    import { electronBoundaries } from "../../packages/core/src/index.ts";

    const role = (name) => `^fixtures/depcruise-electron/[^/]+/src/${name}/`;

    export default {
      forbidden: [
        ...electronBoundaries({
          main: role("main"),
          preload: role("preload"),
          renderer: role("renderer"),
          shared: role("shared"),
        }),
      ],
      options: { doNotFollow: { path: "node_modules" }, tsPreCompilationDeps: true },
    };

From the repo root,
`pnpm exec depcruise --config fixtures/depcruise-electron/app.config.mjs --output-type err-long fixtures/depcruise-electron/bad`
prints nine violations, each `error electron-…: from → to` followed by the rule's comment with its
source and `Fix:`, ends with `x 9 dependency violations (9 errors, 0 warnings)` and exits 9
(dependency-cruiser exits with the number of errors). On `fixtures/depcruise-electron/good` it
prints `no dependency violations found` and exits 0. This repo has no Electron code: its own
`.dependency-cruiser.cjs` does not use the preset.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs depcruise-electron-preset`. It runs the
repo's dependency-cruiser (`node_modules/dependency-cruiser/bin/dependency-cruiser.mjs`) with
`--output-type err-long` and asserts the exit code, the exact set of violation lines
(`rule: from → to`) and a `Fix:` in every violation:

- `fixtures/depcruise-electron/good` (main imports `electron`, `node:path` and shared code, the
  preload requires `electron` and shared code, the renderer imports shared code and, in
  `version.ts`, the preload's API type with `import type`) exits 0 with no violation, with
  `app.config.mjs` and with `electron-builtin.config.mjs` (the same config with `electron` added
  to `builtInModules`).
- `fixtures/depcruise-electron/bad` exits 9 with exactly one violation per rule, with both
  configs: the renderer imports `node:fs`, `electron`, `main/window.js` and `preload/index.cjs`;
  the preload requires `node:path` and `main/window.js`; `main/window.js` imports
  `renderer/view.js`; shared code imports `node:os` and `renderer/view.js`.
- A temp copy of `good/` whose renderer gains `event.ts` with
  `import type { IpcRendererEvent } from "electron"` exits 0 with `electron-builtin.config.mjs`,
  and exits 1 with exactly `electron-renderer-no-electron` with `app.config.mjs`, where `electron`
  is not installed (see Gotchas).
- The Electron reference app (`fixtures/reference/electron/main.js`, `preload.cjs`,
  `renderer.js`) with `fixtures/depcruise-electron/reference.config.mjs` exits 0 with no
  violation.
- Temp copies of those three files under `fixtures/reference/electron/` in a temp root, run with
  the temp root as working directory (so the reported paths stay repo-relative): with
  `require("./main.js")` appended to `preload.cjs` it exits 1 with exactly
  `electron-preload-no-main: fixtures/reference/electron/preload.cjs → fixtures/reference/electron/main.js`;
  with `import "node:fs";` appended to `renderer.js` it exits 1 with exactly
  `electron-renderer-no-node: fixtures/reference/electron/renderer.js → fs`, which shows the
  config's `renderer` pattern matches.

## Gotchas

- dependency-cruiser reports a Node built-in without its `node:` prefix (`node:fs` becomes `fs`)
  and an unresolved `electron` by its bare name; the rules match both, and a resolved
  `node_modules/electron/…` path (also under pnpm's `.pnpm/`).
- `err-long` wraps the comment at about 80 columns, so `Fix:` can end a line; match it with
  whitespace after it, not a single space.
- dependency-cruiser drops the type-only mark of an import it cannot resolve: an
  `import type … from "electron"` is `unknown`, not `type-only`, while `electron` is not
  installed, and `electron-renderer-no-electron` reports it. Cruise after installing the app's
  dependencies, or count `electron` as built in. dependency-cruiser also counts
  `import { type X } from "electron"` as type-only, although TypeScript with
  `verbatimModuleSyntax` keeps an empty import of the module: write `import type`.
- The reference app's page script is `renderer.js`, loaded by `index.html`; dependency-cruiser
  reads no HTML, so the renderer is cruised as that one file. The reference app has no shared
  code, so its config passes no `shared`. Its `package.json` and lockfile are protected: the
  driver only reads its files and changes copies.
- The fixture configs import `core` from its `.ts` sources through Node's type stripping; a
  consumer outside this repo imports `electronBoundaries` from `@trellis/core` instead.
