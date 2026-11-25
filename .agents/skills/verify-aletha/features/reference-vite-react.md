---
covers:
  - "fixtures/reference/vite-react/**"
last_verified: 2026-11-22
status: verified
---

# reference-vite-react

## Sub-features

- The Vite/React reference fixture (`fixtures/reference/vite-react/`, spec in
  `docs/architecture.md`, "Reference fixtures") builds for production with its own Vite and is
  served as static files; `aletha drive web` opens the build and works it like a user.
- The page titled `Aletha reference app` has a heading of that name, a counter button
  `Count: 0` that one click raises to `Count: 1`, a todo form (textbox `New todo`, button `Add`)
  that shows the alert `Enter a todo first` and adds nothing on an empty input and lists a todo
  added with Enter, and a `Dark mode` checkbox.
- The app logs `console.info("reference app ready")` once on start; `aletha drive web console`
  lists it as `[INFO] reference app ready`.
- The fixture carries no Aletha hints (no `.agents/`, feature map or `AGENTS.md`): this map and
  its driver live in the `verify-aletha` skill, outside the fixture, so V-1 finds the app on its
  own.

## How to get to it (user POV)

Install the fixture once (its own workspace, outside the root install):
`pnpm --dir fixtures/reference/vite-react install --frozen-lockfile --ignore-scripts`. Build and
serve it with `pnpm --dir fixtures/reference/vite-react run build` and
`pnpm --dir fixtures/reference/vite-react run preview` (or `run dev` while editing), then drive it
from the repo: `aletha drive web open http://localhost:4173/` (`vite preview` listens on
`localhost`, which is `::1` on macOS, so `127.0.0.1:4173` refuses), `aletha drive web snapshot`,
`aletha drive web click e5`, `aletha drive web fill e9 "Buy milk"`,
`aletha drive web press Enter`, `aletha drive web console`, `aletha drive web close`.
`pnpm --dir fixtures/reference/vite-react run smoke` builds, starts `vite preview` on a free port,
checks the HTML and prints `smoke ok: vite-react`; the `fixtures` CI job runs exactly that.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs reference-vite-react` after the fixture
install above; without it the driver fails at once and names the install. It builds the fixture
with `node_modules/vite/bin/vite.js build --outDir` into an `aletha-verify-*` temp dir (the
fixture's own `dist/` stays untouched and the temp path is never printed), serves the build with
`node:http` on 127.0.0.1 at port 0 from the driver's process, and runs the CLI asynchronously from
the repo root with session `reference-vite-react-` plus the PID, printing `<origin>` and
`<session>` instead of port and PID. It asserts: `open` prints `opened: <origin>/`; `snapshot`
shows the heading `Aletha reference app`, `button "Count: 0"`, `textbox "New todo"`,
`button "Add"` and `checkbox "Dark mode"`; a click on the counter's ref, then `snapshot` shows
`button "Count: 1"`; a click on `Add` with the input empty, then `snapshot` shows
`alert … : Enter a todo first` and no list item; `fill` on the textbox ref with `Buy milk` and
`press Enter`, then `snapshot` lists `Buy milk` and the alert is gone; a click on the checkbox,
then `snapshot` shows `checkbox "Dark mode" [checked]`; `console` lists
`[INFO] reference app ready`; `close` prints `closed: session <session>`, and `playwright cli list`
no longer shows the session. Every step must exit 0. The static server answers 404 for anything
that is not a file of the build. A `finally` closes the session, stops the server and removes the
session's output directory; the
temp build is removed when the process ends. Not a proof criterion re-run in CI: `gate-exec` has
no fixture install and no network to make one; the `fixtures` job installs, builds and runs the
HTTP smoke instead.

## Gotchas

- This driver does not drive the dark-mode setting surviving a reload yet: `press F5` is accepted
  (`ok: press F5`) but the headless browser does not reload, and a second `open` starts a fresh
  isolated profile without the `localStorage` entry. Since #219 `aletha drive web reload` reloads
  the page and `aletha drive web style <target> <property>` reads a colour.
- The ARIA snapshot quotes a line whose name contains a colon (`'button "Count: 1" [ref=e13]'`)
  and prints list items as `listitem [ref=e16]: Buy milk`; assert on parts, not on whole lines.
- Refs stay the same across snapshots of one page in Playwright 1.65.1 (`e9` is the textbox
  throughout), except for elements React replaces: the counter button's ref changes after its
  first click.
- The console line ends in the hashed asset name and a line number (`index-<hash>.js:8`); it
  changes with every fixture edit, so only the message is asserted.
