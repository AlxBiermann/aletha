## Summary

The ticket asked for the second reference app V-1 and the web driver are accepted on: the same
small app as the Vite/React fixture (title, counter, todo list with the empty-input alert, dark
mode in `localStorage`, the console message), built with Next.js 16.4.6 under
`fixtures/reference/next/`, plus one thing only Next.js has, a route handler `/api/health`
answering `{"ok":true}` on the server. It builds and starts without any network access, its build
leaves nothing new for git, and the `fixtures` CI job installs, builds and smoke-tests it. The PR
waits for you because the fixture's `package.json`, `pnpm-lock.yaml` and `pnpm-workspace.yaml` are
owner paths since #216; nothing else in it is protected.

## Changes

- New fixture `fixtures/reference/next/`: `next@16.4.6`, `react@19.3.1`, `react-dom@19.3.1`, exact,
  in its own pnpm workspace outside the root one; App Router in JavaScript (`.jsx`), no TypeScript
  file, so `next build` writes no `tsconfig.json` or `next-env.d.ts`.
- `next.config.mjs` turns off two Next.js 16.4 defaults that reach beyond the app:
  `next build` querying npm's security advisories (`experimental.agentUpgrade: false`) and
  `next dev` writing an `AGENTS.md` into the app for a coding agent (`agentRules: false`). Build
  output goes to `dist/` instead of `.next/`, which git, Prettier and ESLint already ignore.
- Telemetry is off by environment (`NEXT_TELEMETRY_DISABLED=1`; Next.js has no config key for it):
  `smoke.mjs` sets it for every Next.js process, the `fixtures` job already did, and the docs and
  feature map tell users to set it.
- `smoke.mjs` (same contract as the Vite one): `next build`, `next start` on a free port of
  127.0.0.1, checks `/` and `/api/health`, stops the server and prints `smoke ok: next`.
- New `verify-trellis` driver and feature map `reference-next`: builds the fixture, starts the
  server, checks `/api/health`, drives the page with `trellis drive web` through the same steps as
  the Vite fixture, then checks that no connection beyond 127.0.0.1 was made and the server is
  gone.
- `docs/architecture.md`, "Reference fixtures": the Next.js notes (offline settings, install
  scripts, `dist/`, the smoke's route-handler check); since the Electron fixture (#168) merged
  first, the section's shared lists (intro, drivers, linted files, smoke) name all three fixtures.

## After merge

none

## Risks and deviations

- Dependencies and install scripts: the lockfile holds 54 packages over all platforms (22 install
  on macOS: `next`, `react`, `react-dom`, `@next/env`, `@next/swc-darwin-arm64`, `@swc/helpers`,
  `styled-jsx`, `postcss`, `nanoid`, `picocolors`, `source-map-js`, `caniuse-lite`,
  `baseline-browser-mapping`, `client-only`, `scheduler`, `sharp`, `@img/colour`,
  `@img/sharp-darwin-arm64`, `@img/sharp-libvips-darwin-arm64`, `detect-libc`, `semver`, `tslib`).
  I checked every package in the lockfile against the registry: none has a `preinstall`,
  `install` or `postinstall` script or a `binding.gyp` at its root (`sharp@0.35.5` keeps one under
  `src/` with only a `build` script). The native parts (`@next/swc-<platform>`,
  `@img/sharp-<platform>`, `@img/sharp-libvips-<platform>`) are optional platform packages, so
  `--ignore-scripts` leaves nothing unbuilt and the build works. Install on macOS with an empty
  store: 4.7 s, 328 MB in `node_modules`.
- I changed the ticket's plan in one place: build output in `dist/` instead of a fixture
  `.gitignore` for `.next/`. The gate's Prettier reads only the root `.prettierignore` and
  ESLint's flat config reads no `.gitignore`, so after a local build `pnpm gate` would have
  checked `.next/`.
- "No network" is checked by the driver with a recorder for Node's network APIs (it caught the
  telemetry and the advisory query before the settings; the driver first proves the recorder
  catches a probe connection) and once by hand with a macOS sandbox that denied every outbound
  connection beyond 127.0.0.1 (the smoke passed). Native Turbopack code is only covered by that
  manual run.
- Differences from the Vite fixture: a server (`next start`) instead of a static server; `/` is
  prerendered and hydrated, so the dark-mode box is unchecked in the server HTML and reads
  `localStorage` after hydration, and the start message is logged when the client code loads,
  guarded so it does not also run on the server; Next.js adds an empty route-announcer `alert` to
  every page; the extra route handler; three config settings and the telemetry variable to stay
  offline; 22 instead of 20 packages, but 328 MB instead of 42 MB.
- The browser drive runs locally only (no fixture install in `gate-exec`); it passed on
  2026-11-23 and is recorded by the feature map's `last_verified`.
- The `fixtures (next)` CI job was green on this PR before #168 merged, in 27 s (install 4.8 s, 22
  packages on Linux too; smoke 11 s, ending `smoke ok: next`):
  https://github.com/AlxBiermann/trellis/actions/runs/45194038284/job/137759714984. It is not a
  required check; after the merge of `main` it runs for `electron`, `next` and `vite-react` (see
  the PR's checks).

## Untested until merge

none
