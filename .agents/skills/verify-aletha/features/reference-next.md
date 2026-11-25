---
covers:
  - "fixtures/reference/next/**"
last_verified: 2026-11-23
status: verified
---

# reference-next

## Sub-features

- The Next.js reference fixture (`fixtures/reference/next/`, spec in `docs/architecture.md`,
  "Reference fixtures") builds for production with its own Next.js into `dist/` and runs under
  `next start`; `aletha drive web` opens the server-rendered page and works it like a user.
- The same app as `reference-vite-react`: the page titled `Aletha reference app` has a heading of
  that name, a counter button `Count: 0` that one click raises to `Count: 1`, a todo form (textbox
  `New todo`, button `Add`) that shows the alert `Enter a todo first` and adds nothing on an empty
  input and lists a todo added with Enter, and a `Dark mode` checkbox stored in `localStorage`.
  `console.info("reference app ready")` runs once when the page's client code loads (also under
  `next dev`); `aletha drive web console` lists it as `[INFO] reference app ready`, the only
  message (no hydration error or warning).
- What only Next.js has: the route handler `app/api/health/route.js`, rendered on the server for
  every request (`ƒ /api/health` in the build's route list), answers `GET /api/health` with
  `200`, `application/json` and `{"ok":true}`. `/` is prerendered at build time.
- No network at build or start: `next.config.mjs` turns off the build's npm advisory query
  (`experimental.agentUpgrade: false`) and the `AGENTS.md` that `next dev` writes for coding agents
  (`agentRules: false`); telemetry is off with `NEXT_TELEMETRY_DISABLED=1`, which has no config key.
- A build leaves nothing git sees: output in `dist/` (ignored by the root `.gitignore`, ESLint and
  Prettier), and without TypeScript files no `tsconfig.json` or `next-env.d.ts`.
- The fixture carries no Aletha hints (no `.agents/`, feature map or `AGENTS.md`): this map and
  its driver live in the `verify-aletha` skill, outside the fixture.

## How to get to it (user POV)

Install the fixture once (its own workspace, outside the root install):
`pnpm --dir fixtures/reference/next install --frozen-lockfile --ignore-scripts`. Turn telemetry
off in the shell (`export NEXT_TELEMETRY_DISABLED=1`), then build and serve it with
`pnpm --dir fixtures/reference/next run build` and `pnpm --dir fixtures/reference/next run start`
(`next start` listens on port 3000; or `run dev` while editing), then drive it from the repo:
`aletha drive web open http://127.0.0.1:3000/`, `aletha drive web snapshot`,
`aletha drive web click e4`, `aletha drive web fill e8 "Buy milk"`,
`aletha drive web press Enter`, `aletha drive web console`, `aletha drive web close`, and
`curl http://127.0.0.1:3000/api/health`. `pnpm --dir fixtures/reference/next run smoke` builds,
starts `next start` on a free port, checks `/` and `/api/health` and prints `smoke ok: next`; the
`fixtures` CI job runs exactly that.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs reference-next` after the fixture
install above; without it the driver fails at once and names the install. It writes a preload into
an `aletha-verify-*` temp dir that records every socket connect, `dns.lookup` and `fetch` that does
not target the loopback interface, and first checks the recorder itself: a `node -e` probe whose
`http.get` reaches for `http://192.0.2.1/` and whose `fetch` reaches for `http://192.0.2.2/`
(TEST-NET-1, never routed) must be recorded as `connect 192.0.2.1:80` and
`fetch http://192.0.2.2/`. Both Next.js processes then run with that preload,
`NEXT_TELEMETRY_DISABLED=1`, `NO_COLOR=1`, and without `CI`. It builds the fixture in place
with `node_modules/next/dist/bin/next build` (output in the git-ignored `dist/`), asserts the route
list shows `○ /` (prerendered) and `ƒ /api/health` (rendered on demand), and compares
`git status --porcelain --untracked-files=all` of the fixture with the one before the build. It
starts `next start -H 127.0.0.1 -p <free port>` and waits up to 30 s for `/`. It asserts:
`GET /api/health` answers `200`, `application/json`, `{"ok":true}`; then the same
`aletha drive web` steps as `reference-vite-react` (session `reference-next-` plus the PID,
printed as `<session>`, the origin as `<origin>`): `open` prints `opened: <origin>/`; `snapshot`
shows the heading `Aletha reference app`, `button "Count: 0"`, `textbox "New todo"`,
`button "Add"` and `checkbox "Dark mode"`; a click on the counter, then `button "Count: 1"`; a
click on `Add` with the input empty, then an alert `Enter a todo first` and no list item; `fill`
with `Buy milk` and `press Enter`, then `Buy milk` listed and the alert gone; a click on the
checkbox, then `checkbox "Dark mode" [checked]`; `console` shows
`Total messages: 1 (Errors: 0, Warnings: 0)` and `[INFO] reference app ready`; `close` prints
`closed: session <session>` and `playwright cli list` no longer shows the session. Then it stops
the server (SIGTERM, SIGKILL after 10 s) and asserts that the process ended and `<origin>/`
refuses connections, that the recorder logged nothing, and that `git status` of the fixture is
still the one from before the build. Every step must exit 0. A `finally` closes the session,
stops the server if it still runs and removes the session's output directory; the temp dir is
removed when the process ends. Not a proof criterion re-run in CI: `gate-exec` has no fixture
install and no network to make one; the `fixtures` job installs, builds and runs the HTTP smoke
instead.

## Gotchas

- Next.js 16.4 defaults that reach beyond the app, each turned off in `next.config.mjs` and
  checked with 16.4.6: `next build` fetches
  `https://registry.npmjs.org/-/npm/v1/security/advisories/bulk` (`experimental.agentUpgrade`,
  default `"security"`; the build prints `⨯ agentUpgrade` under "Experiments" once it is off), and
  `next dev` writes an `AGENTS.md` into the app when it detects a coding agent (`agentRules`,
  default `true`). Telemetry (`telemetry.nextjs.org`) has no config key; only
  `NEXT_TELEMETRY_DISABLED=1` or the per-user `next telemetry disable` turn it off.
- The recorder sees Node's network APIs only, not Turbopack's native code. On 2026-11-23 the
  smoke (build and start) also passed under a macOS sandbox that denied every outbound connection
  beyond the loopback interface (`sandbox-exec` with `(deny network-outbound)`).
- Next.js renders a route announcer as an empty `alert` at the end of every page
  (`- alert [ref=e12]` in the snapshot), so "the page shows an alert" is no assertion here: the
  driver matches the alert line that holds `Enter a todo first`.
- The console line ends in a hashed chunk name (`/_next/static/chunks/<hash>.js:0`); it changes
  with every fixture edit, so only the message is asserted.
- `distDir: "dist"` instead of the default `.next/`: a `.gitignore` inside the fixture would hide
  `.next/` from git, but the gate's `format` reads only the root `.prettierignore` and ESLint's
  flat config reads no `.gitignore`, so both would check the build output after a local build.
- The dark-mode checkbox is unchecked in the server-rendered HTML and reads `localStorage` in an
  effect after hydration (reading it during render would make server and client HTML differ). As
  in `reference-vite-react`, this driver does not drive the setting surviving a reload yet;
  `aletha drive web reload` exists since #219.
- `next start` spawns no child process; SIGTERM ends it.
