---
covers:
  - "fixtures/reference/electron/**"
last_verified: 2026-11-23
status: verified
---

# reference-electron

## Sub-features

- The Electron reference fixture (`fixtures/reference/electron/`, spec in `docs/architecture.md`,
  "Reference fixtures") is the reference app as a desktop app: `electron@45.4.1`, no bundler, no
  framework; `main.js` (ES module), `preload.cjs`, `index.html` with a Content-Security-Policy,
  `renderer.js` and `styles.css`.
- The window titled `Trellis reference app` has a heading of that name, a counter button
  `Count: 0` that one click raises to `Count: 1`, a todo form (textbox `New todo`, button `Add`)
  that shows the alert `Enter a todo first` and adds nothing on an empty input and lists a todo
  added with Enter, and a `Dark mode` checkbox kept in `localStorage` across a reload. The page
  logs `console.info("reference app ready")` on start.
- The Electron-only part: the page shows `Electron 45.4.1`, which the main process answers over
  IPC (`ipcMain.handle("app:version")`) to the one call the preload exposes, `window.app.version()`.
- The window is locked down: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`,
  new windows denied, navigation away prevented, every permission request denied, and
  `app:version` answers only the app's own page; closing the window quits the app on every
  platform. `--hidden` opens it without showing it.
- `smoke.mjs` downloads Electron's binary with Electron's own installer when it is missing, starts
  the app hidden with `--remote-debugging-port=0` and a temp profile, checks all of the above over
  the Chrome DevTools Protocol, quits through `window.close()`, checks that no process of the app
  is left and prints `smoke ok: electron`. A binary that is missing and cannot be downloaded ends
  it with one line naming `pnpm --dir fixtures/reference/electron exec install-electron`.
- The fixture carries no Trellis hints (no `.agents/`, feature map or `AGENTS.md`): this map and
  its driver live in the `verify-trellis` skill, outside the fixture.

## How to get to it (user POV)

Install the fixture once (its own workspace, outside the root install):
`pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts`. Electron's
binary is not part of that install (the `electron` package has no install script); get it once
with `pnpm --dir fixtures/reference/electron exec install-electron`, which downloads
`electron-v45.4.1-<platform>-<arch>.zip` from `github.com/electron/electron/releases` (about
120 MB), checks it against the `checksums.json` of the locked package, caches it in the user's
cache folder (`~/Library/Caches/electron` on macOS, `~/.cache/electron` on Linux) and unpacks it
into the fixture's `node_modules/electron/dist/`, all outside git. Then
`pnpm --dir fixtures/reference/electron start` opens the window, and
`pnpm --dir fixtures/reference/electron run smoke` runs the smoke (on Linux under `xvfb-run -a`);
the `fixtures` CI job runs exactly that after
`sysctl kernel.apparmor_restrict_unprivileged_userns=0`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs reference-electron` after the install
and the binary download above; without either it fails at once and names the command, and it never
downloads. It runs `node fixtures/reference/electron/smoke.mjs` (under `xvfb-run -a` on Linux
without a display) and asserts exit 0, every `ok:` line of the smoke (DevTools on 127.0.0.1 at an
ephemeral port; the title; `Electron 45.4.1` from IPC; no `require` or `process` in the page and
`window.app` with only `version`; the counter; the empty `Add` alert; `Buy milk` added with a
trusted Enter; `Dark mode` checked and still checked after a reload; the console message;
`window.close()` quitting with exit 0; no process left), `smoke ok: electron` as the last line, and
no port or temp path in the output. Then it runs the smoke with `ELECTRON_OVERRIDE_DIST_PATH` on a
missing folder, `electron_config_cache` on an empty one and `ELECTRON_MIRROR` on a closed port of
127.0.0.1 (and without any `npm_config_electron_*`, `npm_package_config_electron_*` or
`ELECTRON_CUSTOM_*` variable, which `@electron/get` would prefer to the mirror), and asserts exit
1, no `smoke ok`, the real install untouched (its `path.txt`, which the installer rewrites on
every unpack, keeps its time), and the last line
`smoke failed: electron: the Electron 45.4.1 binary is missing and its download failed; run`
followed by the command. The transcript shows the smoke's output and only the last line of the
failure, so it carries no port, PID or temp path. Not a proof criterion re-run in CI: `gate-exec`
has no fixture install and no network; the `fixtures` job runs the smoke on Linux instead.

## Gotchas

- `await app.whenReady()` at the top level of an ES module main never resolves: the ready event
  waits for the main module to finish evaluating. `main.js` chains `.then` instead.
- A classic `<script>` cannot declare `const { document } = globalThis` at its top level (the
  page's `document` is a non-configurable global); `renderer.js` is a module script, which also
  loads from `file://` in Electron.
- A synthetic `KeyboardEvent` does not submit a form; the smoke presses Enter with CDP's
  `Input.dispatchKeyEvent` (a trusted event), which works in a hidden window.
- `Runtime.enable` replays console messages logged before it, so the start message is seen even
  though the smoke connects after the page loaded.
- Electron's installer treats an existing `ELECTRON_OVERRIDE_DIST_PATH` folder as installed
  without looking for the binary inside it, and always unpacks into the package's own `dist/`
  whatever that variable says; the driver points it at a folder that does not exist and makes the
  download fail.
- Electron's helper processes (GPU, network, renderer) are descendants of its main process and
  carry `--user-data-dir` on their command line. Before it quits the app, the smoke notes the main
  process, its descendants and every process with its temp profile (`ps -A -ww -o pid,ppid,command`);
  after the quit it waits up to 10 s for all of them to end. Other Electron processes, also from
  the same fixture install, are never matched or touched.
- macOS prints `sandbox_extension_issue_file_to_process failed … (Operation not permitted)` when
  Electron starts inside a sandboxed shell; the app runs anyway.
