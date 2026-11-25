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
`fill`, `press`, `snapshot`, `screenshot`, `console`, `video start|chapter|stop`,
`trace start|stop`, `close`.

## Web sessions

`open` writes a Playwright CLI config into the output directory (an isolated headless Chromium, the
allowed origins, the idle timeout) and runs `playwright cli open`. Each later call is a new
process that reaches the session's daemon through Playwright's own session file. The details, the
recording state and every refusal line are in the `drive-web` feature map.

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
