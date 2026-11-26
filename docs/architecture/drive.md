# Drivers (V-2)

V-2 asks for drivers for the web (Playwright CLI) and for Electron and performance (CDP), with
click, type, snapshot, screenshot, video, console and trace over one CLI. That CLI is
`aletha drive web <action>` (`packages/cli/src/verify/`, feature map `drive-web`). There is one
driver, not two: a web page and an Electron app are driven through the same Playwright CLI session,
and only the way the session starts differs.

| Start                                | What it drives                                                                   | Who owns the process                                                                    |
| ------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `aletha drive web open <url>`        | a headless Chromium that Playwright launches for the session, profile in memory  | Playwright's session daemon; `close` ends browser and daemon                            |
| `aletha drive web attach <endpoint>` | an app that already runs: Electron, or any Chromium started with a DevTools port | whoever started the app; `close` ends the session and the daemon, the app keeps running |

After either start the actions are the same calls on the same kind of session: `click`, `type`,
`fill`, `press`, `reload`, `style`, `snapshot`, `screenshot`, `console`,
`video start|chapter|stop`, `trace start|stop`, `close`.

## Web sessions

`open` writes a Playwright CLI config into the output directory (an isolated headless Chromium, the
allowed origins, the idle timeout) and runs `playwright cli open`. Each later call is a new
process that reaches the session's daemon through Playwright's own session file. The details, the
recording state and every refusal line are in the `drive-web` feature map.

`reload` runs Playwright's `reload`, which waits for the page's `load` event: what the page keeps
in memory starts again, what it keeps in `localStorage` stays (measured 2026-11-25 with Playwright
1.65.1 on the fixture page: `Count: 1` became `Count: 0`, `Dark mode` stayed checked and the
background stayed `rgb(17, 17, 17)`; the same on the hidden Electron reference fixture through
`attach`). Neither `press F5` (accepted, reloads nothing) nor a second `open` (a new, empty
profile) does that. `style <target> <property>` is the one read of the page beyond the snapshot:
the computed value of one CSS property of one element, through Playwright's `eval`. `eval` runs
any function in the page, so Aletha has no `eval` action; `style` sends one fixed function,
`(element) => getComputedStyle(element).getPropertyValue("<property>")`, in which only the
property name varies, and that name must match `^-{0,2}[a-z][a-z0-9-]*$` before Playwright runs. The
target goes to Playwright as its own argument and is resolved as a ref, selector or locator, never
as script; one that starts with `-` is refused, because Playwright would read it as an option of
its `eval` (`--filename=<path>` writes the result into a file).

## Electron and other Chromium-based apps: `attach` over CDP

An Electron app is a Chromium with a main process in front of it. Started with
`--remote-debugging-port=<port>`, it prints `DevTools listening on ws://127.0.0.1:<port>/…` on
stderr and answers the Chrome DevTools Protocol (CDP) on that port.
`aletha drive web attach http://127.0.0.1:<port>` then:

1. Checks the endpoint without connecting (the loopback rule below).
2. Waits until the app has a window, on an event and never on a timer: `GET /json/version` names
   the browser's DevTools socket; on it `Target.setDiscoverTargets` reports every existing and
   every new target as `Target.targetCreated`, and the first target of type `page` ends the wait.
   The deadline is `--timeout` (1 to 600 s, default 30) as one `AbortSignal.timeout`. Both
   requests are made with `node:http` (`cli/src/verify/attach-http.ts`), the WebSocket client
   written by hand, so that each connection can be dropped the moment the wait ends. An answer,
   a frame or a message above 4 MiB, and a message in more than 64 frames, is refused instead of
   buffered (Chromium's messages are a few hundred bytes in one frame).
3. Starts the session as `open` does (a stale session of the name is closed, unfinished recordings
   are discarded) with a config that holds the output directory only, and runs
   `playwright cli attach --cdp=<socket> --idle-timeout=900000`, where `<socket>` is the `ws:` URL
   that step 2 checked and used, not the endpoint. Playwright never ends an attached session by
   itself; the idle timeout gives it the 15 minutes of an opened one.
4. Runs one `run-code` that switches on focus emulation in a CDP session it leaves open, and
   waits for the page's `load` state.

The main process is not driven. What it does shows in the page and in the app's own output.

### Who owns the app's process

Not `aletha drive`. A verify skill starts the app in `launch` with `ctx.start`, and the runner owns
that process group, waits for the ready line (`DevTools listening on`) and stops it at the end of
the run (`verify-skill.md`, "Processes a run starts"); a person starts it in a terminal. So the
driver has no process to track, no kill logic and no state for an attached app, and the runner
needs no change: it already ends a feature's session with `aletha drive web close`.

### The loopback rule

A DevTools port gives full control of the app: its pages, its cookies, code execution in them. So
`attach` connects to this machine only. The endpoint must be exactly `http://<host>:<port>` with
host `127.0.0.1`, `localhost` or `[::1]`: no other host, no `https:`, no missing port, no path,
query, fragment or credentials. The check runs before any connection. Aletha's own two requests
go to that host and port and nowhere else: the `GET` follows no redirect, the socket that
`/json/version` names must be `ws:` on the same host and port, a refused WebSocket upgrade is a
failure and never a redirect, and `node:http` without an agent uses no proxy setting. Playwright
is handed that checked socket URL. Handed the `http:` endpoint instead, it would ask
`/json/version/` a second time, follow a redirect there and connect to whatever socket that
answer names (found in review, reproduced with a second listener).

What the rule does not cover: Playwright follows one redirect on its own WebSocket upgrade
(`followRedirects: true` in the bundled `playwright-core@1.65.1`; read in its source, not run). A
server on the loopback port that answers Aletha's upgrade and redirects Playwright's can send
Playwright elsewhere. Whoever runs such a server already runs code on the machine.

### Why not Chrome DevTools MCP

The PRD row names "CDP, Chrome DevTools MCP" as the means. Aletha uses CDP through the Playwright
it already pins and adds no MCP server: an MCP server is no CLI, so it would not meet the row's own
acceptance ("über eine CLI"); it would be a new dependency with its own telemetry switches
(`--no-usage-statistics`, `--no-performance-crux`); and Playwright 1.65.1 already speaks CDP to a
running app with `attach --cdp`. The performance half of the row (traces of load and runtime
performance) is not built here; `trace start|stop` records Playwright's trace, not a DevTools
performance profile.

### Measured facts

Measured on 2026-11-25 with `playwright@1.65.1`, the Electron reference fixture
(`fixtures/reference/electron/`, `electron@45.4.1`) started with `--hidden`, and Playwright's own
headless Chromium, on macOS.

- **A window comes after the port.** Chromium prints the `DevTools listening` line before Electron
  opens its window. With the window held back by 4 s, `/json/list` was empty and the page target
  arrived as `Target.targetCreated` 4 s later. Playwright's `attach` in that gap exits 1 with
  `Error: Protocol error (Target.createTarget): Not supported` and leaves a session behind. In
  Playwright's own Chromium the same call succeeds and opens `about:blank`, because that browser
  supports `Target.createTarget`. This is why `attach` waits itself, for both.
- **Discovery reports existing targets too.** A socket opened after the window existed got its
  `Target.targetCreated` for the page before the reply to `Target.setDiscoverTargets`.
- **A hidden window stops rendering after a screenshot.** In a window that is not shown, one
  `screenshot` stops every later screencast frame: the trace recorded after it held 0 frames and
  the video was 1530 bytes, against 7 frames and 62 KB without a screenshot. With
  `Emulation.setFocusEmulationEnabled` on, both recorded normally in 5 of 5 runs (8 or 9 frames,
  62 to 74 KB). The emulation lasts only while the CDP session that set it stays open: after
  `detach()` on it, 0 frames and 1530 bytes again. So `attach` never detaches that session.
- **What Playwright says without the checks.** Against a port nothing listens on it prints
  `Daemon process exited with code 1` and a multi-line `connect ECONNREFUSED` object; against a
  plain HTTP server it waits 30 s and prints a multi-line `TimeoutError`. Aletha's lines for both
  come at once.
- **`--cdp` takes a socket URL.** `playwright cli attach --cdp=ws://127.0.0.1:<port>/devtools/browser/<id>`
  attached to the Electron app as the `http:` form did. With `HTTP_PROXY` set, the `http:` form
  failed after 30 s and the `ws:` form attached; nothing reached the proxy either way, nor from
  Aletha's own requests with `NODE_USE_ENV_PROXY=1`.
- **`close` leaves the app.** Playwright answers `Browser '<s>' closed`, then
  `Browser '<s>' is not open.`; the app kept running, and an action afterwards got
  `The browser '<s>' is not open, please run open first`. Aletha's line for that names `open` and
  `attach`.
- **An app that quits while `attach` waits** ends the DevTools socket (to Node's `WebSocket`: an
  error and close code 1006, for SIGTERM and SIGKILL alike).
- **Chromium listens on IPv4.** `http://localhost:<port>` works and `/json/version` then names
  `ws://localhost:<port>/…`; `http://[::1]:<port>` is refused by the port.
- **A silent server cannot hold the process.** Node's `WebSocket` waits for the peer's close
  frame: against a server that never sent one, a client was still alive 8 s after `close()`. With
  the hand-written client and `--timeout 2`, `attach` against such a server ended 3.3 s after its
  start.

### Limits

- Focus emulation is switched on for the one page Playwright attaches to. A second window, or one
  the app opens later, was not measured: expect its video or trace to freeze after a screenshot.
- Linux: an Electron app needs a display; the `reference-electron` driver runs the fixture's smoke
  under `xvfb-run` there. The `drive-web` driver's attach part runs against Playwright's headless
  shell and needs none. Neither was run on Linux for this change.

## Electron

The Electron reference fixture (`fixtures/reference/electron/`, `reference-fixtures.md`) is driven
end to end by the feature `drive-electron` of the `verify-aletha` skill: its driver starts the
app, attaches, runs every verb against the app's real page, closes the session and stops the app.
The feature map holds each assertion.

**Start and attach.** The app's binary is started with the app folder,
`--remote-debugging-port=0` and a fresh `--user-data-dir`. With port `0` the system picks a free
port, so two drives never collide; the port is read from the stderr line
`DevTools listening on ws://127.0.0.1:<port>/…` when it arrives on the stream.
`aletha drive web attach http://127.0.0.1:<port>` runs at once: the line comes before the window,
and `attach` waits for the window itself. A person uses a fixed port instead:
`electron . --remote-debugging-port=9222`, then `aletha drive web attach http://127.0.0.1:9222`.

**The display.** On macOS the fixture's own `--hidden` argument (`show: false`) keeps the window
off the screen; `attach` keeps focus emulation on, so a hidden window goes on painting for video
and trace after a screenshot. On Linux an Electron app needs a display: without `DISPLAY` the
driver starts it under `xvfb-run -a`, as the `reference-electron` driver starts the smoke. Ubuntu
24.04 and later also restrict the unprivileged user namespaces that Electron's sandbox needs; the
`fixtures` workflow lifts that with `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`
before it starts the app.

**Stopping the app.** `close` leaves the app running, so the driver stops what it started: SIGTERM
to the main process by PID, never by a name pattern. The helpers (GPU, network, renderer) inherit
the main process's output streams, so the end of those streams is the event that all of them are
gone; `ps` then shows no process with the run's profile on its command line. Under `xvfb-run` the
started process is the wrapper, and the main process is the one process started from the binary
with the run's profile and without `--type=`.

**Why the drive is no proof criterion.** A stored proof runs again in `gate-exec`, which has no
fixture install, no Electron binary and no network (`reference-fixtures.md`, "Proofs and the
network"). The drive therefore runs locally, after
`pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts` and
`pnpm --dir fixtures/reference/electron exec install-electron`; without them it fails at once and
names the command. The proofs that CI re-runs are that failure, the driver contract and the map's
`covers`. A change to `packages/cli/src/verify/attach*` or to the fixture asks for a new local
drive through `gate:map-drift`.

**What is not here.** The `verify-<app>` skill that Aletha's generator writes for the Electron
fixture, driven through `attach` and committed, is #374; the `fixtures` workflow driving the
committed skills on Linux is #375. Until one of them runs on Actions, the `xvfb-run` path of this
driver is untested.

**Measured** on 2026-11-25 on macOS with `playwright@1.65.1` and `electron@45.4.1`, window not
shown: the drive passed three times in a row with the same transcript, about 17 s each. Each of 3
traces recorded after a screenshot listed 2 entries below `screencast/`, and the video was 50 KB.
The same steps through Playwright's own `attach --cdp`, without focus emulation, gave a video of
1530 bytes and a trace zip without a `screencast/` entry: the two results the driver refuses.
