---
covers:
  - "fixtures/reference/angular/**"
last_verified: 2026-12-09
status: verified
---

# reference-angular

## Sub-features

- The Angular reference fixture (`fixtures/reference/angular/`, spec in
  `docs/architecture/reference-fixtures.md`) builds for production with its own Angular CLI
  (`ng build`, `@angular/build:application`) and is served as static files; `aletha drive web`
  opens the build and works it like a user.
- The same app as `reference-vite-react`: the page titled `Aletha reference app` has a heading of
  that name, a counter button `Count: 0` that one click raises to `Count: 1`, a todo form (textbox
  `New todo`, button `Add`) that shows the alert `Enter a todo first` and adds nothing on an empty
  input and lists a todo added with Enter, and a `Dark mode` checkbox stored in `localStorage`
  that turns the page dark and survives a reload, while the counter and the todos start again.
  `console.info("reference app ready")` runs once the app has bootstrapped;
  `aletha drive web console` lists it as `[INFO] reference app ready`.
- What only Angular has: standalone components with signals and no zone.js
  (`provideZonelessChangeDetection()`); the root component's template is an external file
  (`src/app/app.component.html`), the todo list a child component with an inline `template:` and
  the control flow `@if`/`@for`. The counter's label is a `computed()`, the dark-mode setting is
  written to the page and `localStorage` in an `effect()`.
- No network and nothing git sees at build: `angular.json` turns off analytics
  (`cli.analytics: false`) and the build cache (`cli.cache.enabled: false`, so no
  `.angular/cache/`), `NG_CLI_ANALYTICS=false` is set for every `ng` process, and the output stays
  under `dist/`.
- The fixture carries no Aletha hints (no `.agents/`, feature map or `AGENTS.md`): this map and
  its driver live in the `verify-aletha` skill, outside the fixture.

## How to get to it (user POV)

Install the fixture once (its own workspace, outside the root install):
`pnpm --dir fixtures/reference/angular install --frozen-lockfile --ignore-scripts`. The Angular
CLI needs Node.js 22.22.3, 24.15.0 or 26.0.0 and later; an older Node.js makes `ng` refuse to
start. Build it with `pnpm --dir fixtures/reference/angular run build` (output in
`dist/browser/`), or run `pnpm --dir fixtures/reference/angular run start` (`ng serve`, at
`http://localhost:4200/`) while editing, then drive it from the repo:
`aletha drive web open http://localhost:4200/`, `aletha drive web snapshot`,
`aletha drive web click e5`, `aletha drive web fill e9 "Buy milk"`,
`aletha drive web press Enter`, `aletha drive web reload`, `aletha drive web console`,
`aletha drive web close`. `pnpm --dir fixtures/reference/angular run smoke` builds, serves
`dist/browser/` from a `node:http` server on a free port, checks the HTML and prints
`smoke ok: angular`; the `fixtures` CI job runs exactly that.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs reference-angular` after the fixture
install above, with a Node.js the Angular CLI accepts; without the install the driver fails at
once and names it. It first checks its network recorder: a preload (through `NODE_OPTIONS`) that
logs every socket connect, `dns.lookup` and `fetch` beyond the loopback interface, which must see
a probe's two connections to TEST-NET-1 addresses. It then builds the fixture with
`node_modules/@angular/cli/bin/ng.js build --output-path` into an `aletha-verify-*` temp dir
(the fixture's own `dist/` stays untouched and the temp path is never printed) under that
recorder, and asserts that `ng build` recorded no connection and that `git status` of the fixture
is unchanged (no `.angular/cache/`). It serves the build's `browser/` folder with `node:http` on
127.0.0.1 at port 0 from the driver's process (404 for anything that is not a file of the build),
and runs the CLI asynchronously from the repo root with session `reference-angular-` plus the
PID, printing `<origin>` and `<session>` instead of port and PID. It asserts: `open` prints
`opened: <origin>/`; `snapshot` shows the heading `Aletha reference app`, `button "Count: 0"`,
`textbox "New todo"`, `button "Add"` and `checkbox "Dark mode"`; a click on the counter's ref,
then `snapshot` shows `button "Count: 1"`; a click on `Add` with the input empty, then `snapshot`
shows `alert … : Enter a todo first` and no list item; `fill` on the textbox ref with `Buy milk`
and `press Enter`, then `snapshot` lists `Buy milk` and the alert is gone;
`style html background-color` is `rgb(255, 255, 255)`; a click on the checkbox turns it
`rgb(26, 26, 26)`; after `reload` the `snapshot` shows `checkbox "Dark mode" [checked]`,
`button "Count: 0"` and no list item, and the background is still `rgb(26, 26, 26)`; `console`
lists `[INFO] reference app ready`; `close` prints `closed: session <session>`, and
`playwright cli list` no longer shows the session. Every step must exit 0. A `finally` closes the
session, stops the server and removes the session's output directory; the temp build is removed
when the process ends. Not a proof criterion re-run in CI: `gate-exec` has no fixture install and
no network to make one; the `fixtures` job installs, builds and runs the HTTP smoke instead.

## Gotchas

- The recorder sees Node's network APIs only; esbuild's and rolldown's native code is not
  covered. The build has no web font or remote stylesheet to inline, so nothing asks for one.
- Install scripts are off in the fixture's `pnpm-workspace.yaml` (`allowBuilds` false for
  `@parcel/watcher`, `esbuild`, `lmdb` and `msgpackr-extract`): pnpm 11 stops a plain
  `pnpm install` with `ERR_PNPM_IGNORED_BUILDS` until each such package is decided. Their native
  parts come as optional platform packages, so the build needs none of the scripts.
- The ARIA snapshot quotes a line whose name contains a colon (`'button "Count: 1" [ref=e13]'`)
  and prints list items as `listitem [ref=e16]: Buy milk`; assert on parts, not on whole lines.
- The console line ends in the hashed asset name and a line number (`main-<hash>.js:…`); it
  changes with every fixture edit, so only the message is asserted.
- Refs stay the same across snapshots of one page, except for the counter button, whose ref
  changes after its first click (`e5`, then `e14`). After `reload` every ref carries the prefix
  `f1` (`f1e13` for the checkbox), so refs are read again from a snapshot after a reload.
- `console` lists the messages of the current page only: after the reload it shows one
  `[INFO] reference app ready`, the reloaded page's.
