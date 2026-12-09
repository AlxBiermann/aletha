## Summary

The ticket asked for the Angular reference fixture of PRD G-7: the same small app as the other
reference fixtures (title, counter, todo list with the empty-input alert, dark mode in
`localStorage` that survives a reload, the console message), built with Angular 22.3 under
`fixtures/reference/angular/`, with its smoke, a `verify-aletha` driver and a feature map. The
`fixtures` and `audit` CI jobs pick it up on their own as `fixtures (angular)` and
`audit (angular)`. The PR waits for you: besides the fixture's `package.json`, `pnpm-lock.yaml`
and `pnpm-workspace.yaml`, its `tsconfig.json` is protected, because Angular's compiler needs
TypeScript, unlike the JavaScript-only fixtures before it.

## Changes

- New fixture `fixtures/reference/angular/` in its own pnpm workspace, exact versions:
  `@angular/core`, `common`, `compiler`, `platform-browser` and `compiler-cli` 22.3.2,
  `@angular/build` and `@angular/cli` 22.3.0, `typescript` 6.0.3, `rxjs` 7.8.2, `tslib` 2.9.1.
  Scripts `start` (`ng serve`), `build` (`ng build`) and `smoke`.
- The app: standalone components with signals, no zone.js, no router, no SSR, no tests. The root
  component has the external template `src/app/app.component.html`, the todo list is a child
  component with an inline `template:`, `@if`/`@for` control flow, the counter label a
  `computed()`, and the dark-mode setting written in an `effect()`; no `subscribe` anywhere.
- `angular.json` turns off analytics and the build cache (no `.angular/cache/` in the tree);
  build output stays in `dist/`.
- `pnpm-workspace.yaml` sets `allowBuilds: false` for the four packages with install scripts
  (`esbuild`, `lmdb`, `msgpackr-extract`, `@parcel/watcher`): pnpm 11 refuses a plain
  `pnpm install` until each is decided, and the build needs none of them.
- `smoke.mjs`: fails at once naming the install when `@angular/build` is missing, runs `ng build`
  with `NG_CLI_ANALYTICS=false`, serves `dist/browser/` from a `node:http` server on a free port
  of 127.0.0.1, checks `/`, stops the server and prints `smoke ok: angular`.
- New `verify-aletha` driver and feature map `reference-angular`: builds under a network recorder
  (after proving the recorder catches a probe connection), checks no connection beyond 127.0.0.1
  and an unchanged `git status`, then drives the page with `aletha drive web`: counter, todos with
  the empty-input alert, dark mode over a `reload` (checkbox and page colour), the console line.
- `docs/architecture/reference-fixtures.md`: a bullet "Angular" (versions, protected files,
  offline settings, install scripts, Node.js minimum, smoke) and the JavaScript-only sentence now
  names the Angular exception.

## After merge

none

## Risks and deviations

- The Angular CLI refuses to start on Node.js older than 22.22.3 or 24.15.0. CI's `.nvmrc` says
  `24`; `actions/setup-node` without `check-latest` takes the runner's cached 24.x (24.22.3 on
  the current Ubuntu images), above that minimum. Locally I ran the smoke and the driver with
  Node.js 24.23.0 (my default 24.14.1 is refused by `ng`).
- Dependencies are not small: the lockfile holds 378 packages over all platforms, 232 install on
  macOS (247 MB in `node_modules`); `@angular/build` alone brings Vite, esbuild, rolldown, Babel
  and Sass. The four install scripts are fallbacks for native code that also ships as prebuilt
  optional platform packages; the build succeeds after `install --frozen-lockfile --ignore-scripts`.
  `pnpm peers check` reports one unmet optional peer (`@emnapi/core`/`@emnapi/runtime` of
  `@napi-rs/wasm-runtime`, the WebAssembly fallback), which the build does not use.
  `pnpm audit --audit-level high` in the fixture: no known vulnerabilities.
- "No network": the driver's recorder covers Node's network APIs in `ng build`; I also ran the
  smoke once by hand under a macOS sandbox that denied every outbound connection beyond
  127.0.0.1, and it ended `smoke ok: angular`, which also covers esbuild's native code.
- I set `provideZonelessChangeDetection()` explicitly, although Angular 22 is zoneless without
  zone.js, so the choice is visible in the source.
- Build plus smoke took about 1.3 s locally, far within the 60 s timeout; the browser drive ran
  locally on 2026-12-09 and is recorded by the feature map's `last_verified`.
- `fixtures (angular)` was green on this PR in 36 s on Node.js 24.22.3 (install 4.6 s, 231
  packages on Linux; smoke 3.4 s with a 1.7 s build, ending `smoke ok: angular`):
  https://github.com/AlxBiermann/aletha/actions/runs/48192311876/job/147923092017.
  `audit (angular)` was green in 26 s:
  https://github.com/AlxBiermann/aletha/actions/runs/48192311876/job/147923091882. Neither is a
  required check.

## Untested until merge

none
