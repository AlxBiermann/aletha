## Summary

The ticket asked for the SolidJS reference fixture of PRD G-7: the same small app as the other
reference fixtures (title, counter, todo list with the empty-input alert, dark mode in
`localStorage` that survives a reload, the console message), built with Solid 1.9 and Vite under
`fixtures/reference/solid/`, with its smoke, a `verify-aletha` driver and a feature map. The
`fixtures` and `audit` CI jobs pick it up on their own as `fixtures (solid)` and `audit (solid)`.
The PR waits for you because the fixture's `package.json`, `pnpm-lock.yaml` and
`pnpm-workspace.yaml` are protected; no other file of it is.

## Changes

- New fixture `fixtures/reference/solid/` in its own pnpm workspace, exact versions: `solid-js`
  1.9.20, dev `vite` 8.4.2 and `vite-plugin-solid` 2.11.17; scripts `dev`, `build`, `preview`
  and `smoke`. No SolidStart, no TypeScript, browser code and JSX in `.jsx` files.
- The app uses Solid's fine-grained reactivity: the counter's label is a `createMemo`, the todo
  list renders with `<For>` and the alert with `<Show>`, and the dark-mode setting is written to
  `localStorage` and the page's `dark` class in a `createEffect` that touches nothing of Solid's
  state, so it passes the `solid` preset (`aletha/no-derived-create-effect`).
- `smoke.mjs` is the Vite/React one: it fails at once naming the install when Vite is missing,
  runs `vite build`, then `vite preview --strictPort` on a free port of 127.0.0.1, checks `/`,
  stops the server and prints `smoke ok: solid`.
- New `verify-aletha` driver and feature map `reference-solid`: builds into a temp dir, serves the
  build from the driver and drives it with `aletha drive web`: counter, todos with the
  empty-input alert, dark mode over a `reload` (checkbox and page colour), the console line.
- `docs/architecture/reference-fixtures.md`: a bullet "Solid" (versions, why Solid 1, the
  stack-only part, install scripts, smoke).

## After merge

none

## Risks and deviations

- Install scripts: the lockfile holds 101 packages over all platforms, 75 install on macOS
  (55 MB in `node_modules`); none has a `preinstall`, `install` or `postinstall` script or a
  `binding.gyp`. `vite-plugin-solid` brings Babel (`@babel/core`, `babel-preset-solid`) as plain
  JavaScript, and rolldown, lightningcss and fsevents ship their native parts as optional
  platform packages, so the workspace file needs no `allowBuilds` and
  `install --frozen-lockfile --ignore-scripts` leaves nothing unbuilt.
  `pnpm audit --audit-level high` in the fixture: no known vulnerabilities;
  `pnpm peers check`: no peer dependency issues.
- The driver also drives the dark-mode setting over a `reload` (as `reference-angular` does),
  which `reference-vite-react` does not yet.
- Build plus smoke took about 1.4 s locally (Node.js 24.14.1, macOS), far within the 60 s
  timeout; the browser drive ran locally on 2026-12-10 and is recorded by the feature map's
  `last_verified`.
- `fixtures (solid)` was green on this PR in 14 s on Node.js 24.22.3 (install 1.1 s, 74
  packages on Linux; smoke about 1.1 s with an 82 ms build, ending `smoke ok: solid`):
  https://github.com/AlxBiermann/aletha/actions/runs/48508699815/job/149021232964.
  `audit (solid)` was green in 12 s:
  https://github.com/AlxBiermann/aletha/actions/runs/48508699815/job/149021232945. Neither is a
  required check.

## Untested until merge

none
