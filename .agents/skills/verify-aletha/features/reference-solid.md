---
covers:
  - "fixtures/reference/solid/**"
last_verified: 2026-12-22
status: verified
---

# reference-solid

## Sub-features

- The Solid reference fixture (`fixtures/reference/solid/`, Solid 1.9 with Vite and
  `vite-plugin-solid`, spec in `docs/architecture/reference-fixtures.md`) builds for production
  with its own Vite and is served as static files; `aletha drive web` opens the build and works it
  like a user.
- The page titled `Aletha reference app` has a heading of that name, a counter button
  `Count: 0` that one click raises to `Count: 1` (its label a `createMemo`), a todo form (textbox
  `New todo`, button `Add`) that shows the alert `Enter a todo first` and adds nothing on an empty
  input and lists a todo added with Enter, and a `Dark mode` checkbox whose setting a
  `createEffect` writes to `localStorage` and to the page's `dark` class, so the page turns dark
  and stays so over a reload.
- The app logs `console.info("reference app ready")` once on start; `aletha drive web console`
  lists it as `[INFO] reference app ready`.
- `pnpm-workspace.yaml` overrides `parse5` with 8.1.1: `babel-plugin-jsx-dom-expressions` 0.40.14
  asks for `^7`, whose releases have GHSA-wp8c-jm64-5g84 (#1243). The override goes once that plugin
  takes a patched release itself.
- The fixture carries no Aletha hints (no `.agents/`, feature map or `AGENTS.md`): this map and
  its driver live in the `verify-aletha` skill, outside the fixture, so V-1 finds the app on its
  own.

## How to get to it (user POV)

Install the fixture once (its own workspace, outside the root install):
`pnpm --dir fixtures/reference/solid install --frozen-lockfile --ignore-scripts`. Build and serve
it with `pnpm --dir fixtures/reference/solid run build` and
`pnpm --dir fixtures/reference/solid run preview` (or `run dev` while editing), then drive it from
the repo: `aletha drive web open http://localhost:4173/` (`vite preview` listens on `localhost`,
which is `::1` on macOS, so `127.0.0.1:4173` refuses), `aletha drive web snapshot`,
`aletha drive web click e5`, `aletha drive web fill e9 "Buy milk"`,
`aletha drive web press Enter`, `aletha drive web style html background-color`,
`aletha drive web reload`, `aletha drive web console`, `aletha drive web close`.
`pnpm --dir fixtures/reference/solid run smoke` builds, starts `vite preview` on a free port,
checks the HTML and prints `smoke ok: solid`; the `fixtures` CI job runs exactly that.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs reference-solid` after the fixture
install above; without it the driver fails at once and names the install. It builds the fixture
with `node_modules/vite/bin/vite.js build --outDir` into an `aletha-verify-*` temp dir (the
fixture's own `dist/` stays untouched and the temp path is never printed), serves the build with
`node:http` on 127.0.0.1 at port 0 from the driver's process, and runs the CLI asynchronously from
the repo root with session `reference-solid-` plus the PID, printing `<origin>` and `<session>`
instead of port and PID. It asserts: `open` prints `opened: <origin>/`; `snapshot` shows the
heading `Aletha reference app`, `button "Count: 0"`, `textbox "New todo"`, `button "Add"` and
`checkbox "Dark mode"`; a click on the counter's ref, then `snapshot` shows `button "Count: 1"`;
a click on `Add` with the input empty, then `snapshot` shows `alert … : Enter a todo first` and no
list item; `fill` on the textbox ref with `Buy milk` and `press Enter`, then `snapshot` lists
`Buy milk` and the alert is gone; `style html background-color` is `rgb(255, 255, 255)`, a click
on the checkbox turns it `rgb(26, 26, 26)`; after `reload`, `snapshot` shows
`checkbox "Dark mode" [checked]`, `button "Count: 0"` and no list item, and the background is
still `rgb(26, 26, 26)`; `console` lists `[INFO] reference app ready`; `close` prints
`closed: session <session>`, and `playwright cli list` no longer shows the session. Every step
must exit 0. The static server answers 404 for anything that is not a file of the build. A
`finally` closes the session, stops the server and removes the session's output directory; the
temp build is removed when the process ends. Not a proof criterion re-run in CI: `gate-exec` has
no fixture install and no network to make one; the `fixtures` job installs, builds and runs the
HTTP smoke instead.

## Gotchas

- The lockfile holds 101 packages over all platforms (75 install on macOS), none with a
  `preinstall`, `install` or `postinstall` script or a `binding.gyp`; `vite-plugin-solid` brings
  Babel (`@babel/core`, `babel-preset-solid`) as plain JavaScript. So the workspace file sets no
  `allowBuilds` and `install --frozen-lockfile --ignore-scripts` leaves nothing unbuilt.
- The ARIA snapshot quotes a line whose name contains a colon (`'button "Count: 1" [ref=e13]'`)
  and prints list items as `listitem [ref=e16]: Buy milk`; assert on parts, not on whole lines.
- Refs stay the same across snapshots of one page, except for the counter button, whose ref
  changes after its first click (`e5`, then `e13`). After `reload` every ref carries the prefix
  `f1` (`f1e12` for the checkbox), so refs are read again from a snapshot after a reload.
- The console line ends in the hashed asset name and a line number (`index-<hash>.js:0`); it
  changes with every fixture edit, so only the message is asserted. After the reload it lists the
  reloaded page's message only.
