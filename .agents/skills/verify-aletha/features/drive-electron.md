---
covers:
  - "packages/cli/src/verify/attach*"
  - "fixtures/reference/electron/**"
last_verified: 2026-12-22
status: verified
---

# drive-electron

## Sub-features

- A real Electron app is driven through `aletha drive web`: the reference fixture
  `fixtures/reference/electron/` (`electron@45.4.1`), started with a DevTools port and attached
  with `aletha drive web attach`. Aletha has no Electron-specific command: after `attach` the
  session is the one a web page gets.
- Starting: the app's binary with `--remote-debugging-port=<port>` prints
  `DevTools listening on ws://127.0.0.1:<port>/…` on stderr. With port `0` the system picks a free
  port and that line is the only place that names it. The line comes before the window exists;
  `attach` waits for the window itself, so it can run the moment the line is there.
- Every verb carries over to the app's page: `snapshot` (the ARIA tree of the window), `click`,
  `fill`, `type` (to the focused element), `press`, `console` (also what the page logged before
  the attach), `screenshot`, `video start|chapter|stop`, `trace start|stop`, `perf start|stop`
  (Chrome's own performance trace of the app's page), `metrics` (the page's counters, with
  `--max` budgets), `close`.
- The main process shows through the page: the fixture's `Electron 45.4.1` paragraph is the main
  process's answer over IPC (`ipcMain.handle("app:version")`) to `window.app.version()`.
- A window that is not shown (`--hidden`, the fixture's own argument for `show: false`) is driven
  like a shown one, and a video or trace recorded after a screenshot still holds frames, because
  `attach` keeps focus emulation on. On Linux it takes screenshots because `attach` also keeps a
  screencast running (#1250): without one Chromium draws no frame of such a window under Xvfb, and
  `screenshot` ended with `TimeoutError: Timeout 5000ms exceeded`.
- `close` ends the session and leaves the app running; whoever started the app stops it. An
  action afterwards exits 1 with the line that names `open` and `attach`; `attach` to the port of
  an app that is gone exits 1 with the nothing-answers line.
- Not driven: the main process itself (its menus, dialogs, its own output), and a second window
  (Playwright attaches to one page; focus emulation is on for that page only).

## How to get to it (user POV)

Start the app with a DevTools port, for example in the app's folder
`electron . --remote-debugging-port=9222`, and wait for its line
`DevTools listening on ws://127.0.0.1:9222/…`. Then, from the repo that has Playwright installed:
`aletha drive web attach http://127.0.0.1:9222`, `aletha drive web snapshot`,
`aletha drive web click "#counter"`, `aletha drive web fill "#new-todo" "Buy milk"`,
`aletha drive web press Enter`, `aletha drive web console`, `aletha drive web screenshot`,
`aletha drive web video start`, `aletha drive web video chapter Counter`,
`aletha drive web video stop`, `aletha drive web trace start`, `aletha drive web trace stop`,
`aletha drive web perf start`, `aletha drive web perf stop`,
`aletha drive web metrics --max Nodes=1500`, and
`aletha drive web close` at the end; then quit the app. The user sees
`attached: http://127.0.0.1:9222 (session aletha)`, one `ok:` line per action, the snapshot YAML,
the console list and one `artifact:` line per file. On Linux without a display the app is started
under `xvfb-run -a`. For the reference fixture, install it once:
`pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts`, then
`pnpm --dir fixtures/reference/electron exec install-electron` (Electron's binary, about 120 MB,
cached in the user's cache folder), and start it with
`pnpm --dir fixtures/reference/electron exec electron . --remote-debugging-port=9222`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs drive-electron` after the install and
the binary download above. Without the install it fails before anything else with
`the fixture is not installed: run` and the install command, without the binary with
`Electron's binary is missing: run` and the download command; it never downloads. It is local
only: `gate-exec` has no fixture install and no network, so this drive is no stored proof.

The driver starts the binary named by `node_modules/electron/path.txt` with the fixture folder,
`--hidden`, `--remote-debugging-port=0` and `--user-data-dir` at an `aletha-verify-*` temp
profile, without `ELECTRON_RUN_AS_NODE`, on Linux without `DISPLAY` under `xvfb-run -a`. It takes
the port from the `DevTools listening on ws://127.0.0.1:<port>/…` line when it arrives on the
app's stderr and runs the CLI from the repo root with session `drive-electron-<pid>`. It asserts,
in this order:

- `attach <endpoint>` prints `attached: <endpoint> (session <session>)`.
- `snapshot` shows `heading "Aletha reference app"`, `Electron 45.4.1` and `button "Count: 0"`.
- `click #counter`, then the snapshot shows `button "Count: 1"`.
- `fill #new-todo "Buy milk"` and `press Enter`; `click #new-todo`, `type "Walk the dog"` and
  `press Enter`; the snapshot shows two list items in this order, `Buy milk` and `Walk the dog`,
  each on its own line.
- `console` lists `[INFO] reference app ready`.
- `screenshot` writes `screenshot-1.png`, which starts with the PNG signature `89 50 4e 47`. It
  comes before perf, video and trace on purpose.
- `perf start`, `click #counter`, `perf stop`: `perf-1.json` parses as JSON, its `traceEvents`
  is a non-empty array and holds an `EventDispatch` event whose `args.data.type` is `click`.
- `metrics --max Nodes=100000` exits 0 and prints the counters, `Documents` first;
  `metrics --max Nodes=1` exits 1 with `drive web: metric over --max: Nodes is <n> (max 1)`.
  Every counter value is shown as `<n>`. Both come before video and trace on purpose: `metrics`
  opens and detaches a CDP session of its own, and the two assertions below on frames fail if
  that ended the focus emulation of `attach`.
- `video start`, `video chapter Counter`, `click #counter`, `video stop`: the video starts with
  `1a 45 df a3`, has DocType `webm` and is larger than the 1530 bytes of a recording without a
  frame; the chapter file has schema 1, `video-1.webm` and the title `Counter`.
- `trace start`, `click #counter`, `trace stop`: the zip starts with `50 4b 03 04` and its
  central directory (read with Node builtins) lists `trace.trace` and at least one entry below
  `screencast/`. The snapshot then shows `button "Count: 4"`.
- `close` prints `closed: session <session>`; the started process has not exited and
  `GET <endpoint>/json/version` answers 200.
- `click #counter` after `close` exits 1 with the one line that names `open` and `attach`.
- The driver sends SIGTERM to the app's main process by PID, waits for its exit event and for the
  end of its output streams (the helpers hold them), and `ps -A -ww -o pid=,command=` shows no
  process with the temp profile on its command line. Then `attach <endpoint>` exits 1 with the
  one nothing-answers line.

The transcript shows `<endpoint>`, `<port>`, `<session>` and `<repo>` (in the console line's
`file:` URL) instead of the run's values and no PID, temp path, duration or byte size; a step
whose output still names the port or the profile fails. Three runs in a row printed the same
bytes. A CLI call that still runs after 120 s is killed and fails its step. After the drive,
passed or failed, every clean-up step runs even when an earlier one failed: `close` on the
session, SIGKILL by PID to every process that still carries the profile and to the started
process, removal of the profile and of the session's output directory. Under `xvfb-run`
Electron's processes are killed first and the wrapper gets 30 s to end by itself, so that it
stops its display server. The drive's own failure is reported first; a failed clean-up step fails
a drive that passed. A start that fails (no `xvfb-run`, for example) is reported as
`could not start` with the cause.

## Gotchas

- Measured 2026-11-25 on macOS (`playwright@1.65.1`, `electron@45.4.1`, window not shown): the
  whole drive takes about 17 s. Without focus emulation, checked with Playwright's own
  `attach --cdp` on the same app, a video recorded after one screenshot was 1530 bytes and the
  trace zip listed `trace.trace`, `trace.network` and `trace.stacks` only; through
  `aletha drive web attach` the zip listed 2 entries below `screencast/` in each of 3 traces and
  the video was 50 KB. Those two assertions are what fail when `attach` loses focus emulation.
- Screencast frames are zip entries named `screencast/page@<id>-<time>.jpeg`. A trace of a page
  that paints nothing new can hold no frame for other reasons; the driver clicks the counter
  while tracing so that the page changes.
- `console` prints the script's `file:` URL with the absolute path of the checkout; the driver
  shows it as `<repo>`.
- `console` lists `reference app ready` although the page logged it before the attach.
- Measured 2026-11-26 by hand on the hidden fixture through `attach` (`playwright@1.65.1`,
  `electron@45.4.1`, macOS): `metrics` read
  `Documents=1 Frames=1 JSEventListeners=16 LayoutObjects=31 Nodes=58 Resources=2` right after
  the attach, twice in a row, and again after one and after three reloads; after one `click`
  `JSEventListeners=29` and `Nodes=60`, until the next reload.
  The perf trace of one click was 659 KB. A second `perf start` was refused by Aletha. A
  `perf start` and then `close`, a new `attach` and `perf start` recorded again: the app does not
  go on tracing for a session that is gone. A video recorded after all of it was 34 KB, not the
  1530 bytes of one without frames.
- `type` has no target: it goes to the focused element, so the driver clicks the input first.
  After the first `press Enter` the fixture empties the input and keeps the focus.
- Electron's helper processes (GPU, network, renderer) carry `--user-data-dir` on their command
  line and inherit the main process's stdout and stderr. The `close` event of the started process
  (all its streams ended) is therefore the event that the helpers are gone too; no polling of
  `ps` is needed, and `ps` right after it showed no process in every run.
- Under `xvfb-run` the process the driver starts is the wrapper script, and a signal to it would
  leave Xvfb and Electron behind. There the driver finds the main process as the one process
  started from the binary with this run's profile and without `--type=`, and signals that PID;
  `xvfb-run` then ends with its command. The whole driver passed on Linux on 2026-12-22 (Debian 12
  arm64 container, `--security-opt seccomp=unconfined` for Chromium's sandbox).
- `--remote-debugging-port=0` together with the driver's own temp profile means several drives,
  or a drive next to the fixture's smoke, do not collide on a port or a profile.
- macOS prints `sandbox_extension_issue_file_to_process failed … (Operation not permitted)` on
  the app's stderr when Electron starts inside a sandboxed shell; the app runs anyway. The driver
  prints the app's output only when the app fails to start.
