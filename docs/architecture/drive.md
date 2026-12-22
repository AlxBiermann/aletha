# Drivers (V-2, V-7)

`aletha drive <driver>` reaches an app the way its users do. There are five drivers:

| Driver   | Surface                                                   | Keeps between two calls                                | Closed by                   |
| -------- | --------------------------------------------------------- | ------------------------------------------------------ | --------------------------- |
| `web`    | a page, and an app built on Chromium                      | a browser and its daemon                               | `aletha drive web close`    |
| `http`   | an HTTP API ([HTTP](#http))                               | cookies and saved values                               | `aletha drive http close`   |
| `db`     | the database behind it, read only ([Database](#database)) | snapshots, which stay as evidence                      | nothing to close            |
| `tty`    | a command line and a terminal UI ([Terminal](#terminal))  | the terminal with the command that runs                | `aletha drive tty close`    |
| `mobile` | an Android app on an emulator ([Mobile](#mobile))         | the device, the refs of the last snapshot, a recording | `aletha drive mobile close` |

## The shape of a driver

What a new driver keeps:

- **One command** `aletha drive <driver> <action>`, registered in `driveCommand()`
  (`packages/cli/src/verify/index.ts`). Every call is a process of its own; what connects the calls is
  the session.
- **`--session <name>` and `--out <dir>`** on every action (`sessionOptions` and `sessionDir` in
  `drive-options.ts`): a session's files go to `.aletha/.cache/drive/<session>/` (below, "Web
  sessions"). State between two calls is one JSON file there, written by a rename and readable by the
  user only (`drive-state.ts`), with its schema and parser in `packages/core/src/drive-state.ts`; a
  file another version wrote is refused with the command that removes it.
- **`runDrive("<driver>", action)`** prints each refusal (`DriveError`) and each expectation that did not
  hold as one line `drive <driver>: …` on standard error and gives exit 1. No stack trace, no secret.
- **`start` or `open` ends an older session of the name**, so a drive needs nothing an earlier one left;
  **`close` is idempotent** and prints `closed: session <s>` or `closed: session <s> was not open`, exit 0.
  A process that outlives a call leads a group of its own, ends itself after 15 idle minutes
  (`IDLE_TIMEOUT_MS`), and is reached through the session's folder, never by its name or a port.
- **The runner closes it.** A driver with something to close is entered in `VERIFY_SESSION_DRIVERS`
  (`packages/core/src/verify-skill-run-processes.ts`) and in `SESSION_NAMES` (`verify-skill/run.ts`):
  from then on `aletha verify drive` closes it at the run's end when `ctx.aletha` used it, the run's
  process record names it, and `aletha verify cleanup` closes it after a killed run.
- **Output from the app never starts at column 0**, where `aletha evidence artifacts` reads
  `artifact:` lines: `http` indents a body, `tty` puts `| ` before a row. A file a driver writes for
  a reviewer is printed as `artifact: <kind> <path>` and entered in `mediaKind`
  (`verify-skill/calls.ts`), or the runner does not pass it on.
- **Waiting is on an event** (output, a socket, a DevTools message) with a deadline from
  `AbortSignal.timeout`, never a sleep.
- **Loopback only**, unless an option names another target.
- A generator reference `references/<surface>.md`, named by the generator's `SKILL.md`; a map and a
  driver of the `verify-aletha` skill; a reference fixture and the generated skill for it.

## Web and Electron

V-2 asks for drivers for the web (Playwright CLI) and for Electron and performance (CDP), with
click, type, snapshot, screenshot, video, console and trace over one CLI. That CLI is
`aletha drive web <action>` (`packages/cli/src/verify/`, feature map `drive-web`). There is one
driver for them, not two: a web page and an Electron app are driven through the same Playwright CLI session,
and only the way the session starts differs.

| Start                                | What it drives                                                                   | Who owns the process                                                                    |
| ------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `aletha drive web open <url>`        | a headless Chromium that Playwright launches for the session, profile in memory  | Playwright's session daemon; `close` ends browser and daemon                            |
| `aletha drive web attach <endpoint>` | an app that already runs: Electron, or any Chromium started with a DevTools port | whoever started the app; `close` ends the session and the daemon, the app keeps running |

After either start the actions are the same calls on the same kind of session: `click`, `type`,
`fill`, `press`, `reload`, `style`, `snapshot`, `screenshot`, `console`,
`video start|chapter|stop`, `trace start|stop`, `perf start|stop`, `metrics`, `close`.

## Web sessions

`open` writes a Playwright CLI config into the output directory (an isolated headless Chromium, the
allowed origins, the idle timeout) and runs `playwright cli open`. Each later call is a new
process that reaches the session's daemon through Playwright's own session file. The details, the
recording state and every refusal line are in the `drive-web` feature map.

Without `--out`, a session's files go to `.aletha/.cache/drive/<session>/` under the state root of
the git top level (`stateRoot`, [local mode](local-mode.md)): the work tree itself when it holds
`.aletha/policy.json` or has no local folder, else the repository's local folder, so local mode
leaves no `.aletha/` folder in the work tree. Outside git it is the working directory. Every
printed path is relative to that root, so it starts with `.aletha/.cache/drive/` in both setups;
`aletha evidence artifacts` registers such a path from the work tree today and from the local
folder once evidence reads the state root (#918). `--out` keeps its meaning: resolved against the
working directory, printed relative to the git top level, the local folder not looked up. A
relative `ALETHA_HOME` in a repository without its own policy is refused before Playwright runs.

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
4. Runs one `run-code` that switches on focus emulation and starts a screencast of one-pixel frames
   in a CDP session it leaves open, and waits for the page's `load` state.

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
running app with `attach --cdp`. The performance half of the row is built the same way, on CDP
through Playwright ("Performance" below): `trace start|stop` records Playwright's trace,
`perf start|stop` Chrome's own performance trace.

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
- **On Linux a hidden window is not drawn at all (#1250).** Measured 2026-12-22 in a Debian 12
  arm64 container with Electron 45.4.1 under `xvfb-run`: over raw CDP the first
  `Page.captureScreenshot` in a window that is not shown never answered, the second one, sent after
  it, did, the third did not again. `Emulation.setFocusEmulationEnabled`, a device metrics
  override, `Page.bringToFront` and `fromSurface: false` changed nothing, although the page ran its
  animation frames; the same window shown answered in 20 to 44 ms. After `Page.startScreencast`
  every screenshot answered in 14 to 61 ms, also after 200 repaints, a reload and seconds without a
  change. Nobody has to read or acknowledge its frames: Chromium stops sending them after the first
  few and goes on drawing. So `attach` starts one, one pixel in size, and leaves it running.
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
off the screen; `attach` keeps focus emulation and a screencast on, so a hidden window goes on
painting for screenshots, video and trace. On Linux an Electron app needs a display: without `DISPLAY` the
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

## Performance

A performance claim needs two things: a trace a person can open, and a number a command can
judge. Both work on every session, one started by `open` and one attached to an app, because both
are CDP calls that Playwright's Chromium API reaches through the session's `run-code`.

| Artifact                  | Commands                               | What it is                                                                                                                                                               |
| ------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a trace a person opens    | `perf start [--name <n>]`, `perf stop` | Chrome's own performance trace (CDP `Tracing`) as one JSON file `<out>/<n>.json`, `{ "traceEvents": […], "metadata": {…} }`; Chrome DevTools' Performance panel loads it |
| a number a command judges | `metrics [--max <Name>=<n>]…`          | what the page holds right now, one counter per line; with `--max`, exit 1 when a counter is above its budget                                                             |

**The trace.** `perf start` runs `page.context().browser().startTracing(page, { path })` with
Playwright's default categories and without screenshots; `perf stop` runs
`browser().stopTracing()`, and Playwright writes the file at the path the start named. Aletha
builds that path: the output directory plus a name that is a drive name (`--name`, default
`perf-<k>`) plus `.json`, written into the function as a JSON string. The name `media-state` is
refused, because `<out>/media-state.json` is the session's state file. The running trace is a
third recording in that state file, next to video and Playwright trace, and it runs next to them.
Aletha refuses a second `perf start` from this state, before Playwright is called: Playwright
refuses it too (`Cannot start recording trace while already recording trace.`), but it has taken
the refused call's path by then, and the running trace is written under the second name (measured
on both days below). A trace that still runs when the session ends is lost with the connection,
so `open`, `attach` and `close` discard it and say so. After `close` on an attached app, a new
`attach` and `perf start` recorded again, on headless Chromium and on the Electron fixture: the
app does not go on tracing for a session that is gone.

**The counters.** `metrics` runs one fixed function: it opens a CDP session of its own on the
page, sends `HeapProfiler.collectGarbage`, `Performance.enable` and `Performance.getMetrics`, and
detaches the session. Of the counters Chromium lists it prints eight, in this order: `Documents`,
`Frames`, `JSEventListeners`, `LayoutObjects`, `Nodes`, `Resources`, `JSHeapUsedSize`,
`JSHeapTotalSize`. An answer that lacks one of them is refused, so a changed Chromium cannot pass
a budget on a counter that was never read. No counter name and no `--max` value reaches
Playwright: a budget is `Name=number` with a whole number of up to 15 digits and a name from the
list below, checked before Playwright is looked up, and judged in Aletha's process. Detaching the
CDP session of `metrics` does not end the focus emulation that `attach` keeps in another one: the
`drive-electron` driver records its video and its trace after `metrics` and still finds frames.

**Why the collection comes first.** Chromium counts objects that are garbage but not collected
yet, so without it a counter tells when the collector last ran. On the `drive-web` fixture page a
fresh `open` read `Documents=4 Frames=4 Nodes=55`, and after two `reload` `Documents=5 Nodes=135`.
With `HeapProfiler.collectGarbage` sent first, every read of that page gave
`Documents=1 Frames=1 JSEventListeners=16 LayoutObjects=24 Nodes=41 Resources=0`: 18 reads in
three fresh sessions, after one and after two reloads, and 6 reads with 40 busy processes next to
the browser (1-minute load rising from 10 to 31). The `drive-web` driver asserts the same in
every run: two reads around a `reload` print the same six object counters.

**Which counters take a budget.**

| Counter                                                                          | `--max` | Why                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Documents`, `Frames`, `JSEventListeners`, `LayoutObjects`, `Nodes`, `Resources` | yes     | they count the objects the page holds; after the collection they were the same number in every read of the same state, at load 2 and at load 31                                                                                                                                                                           |
| `JSHeapUsedSize`                                                                 | yes     | the live bytes after the collection: 1491384 in five of six reads of each of three fresh sessions and 1498100 in the sixth, and the same series with 40 busy processes. The step came at the same read every time, so it follows the calls made, not the time. A budget is a ceiling: leave room above the measured value |
| `JSHeapTotalSize`                                                                | no      | what V8 reserved, not what the page holds: it read 2179072, 2441216 and 2703360 for the same page. It is printed; `--max JSHeapTotalSize=<n>` is refused with a line that names `JSHeapUsedSize`                                                                                                                          |

Any other name is refused with the list of the seven; a check on a counter Aletha does not read
would otherwise pass in silence.

**Why budgets and not timings.** A duration depends on the machine and on what else runs on it,
so a proof built on one gives different results at load 1 and at load 80; the ratchet keeps such
checks out of this repo's tests (`aletha/no-flake-workarounds`, `aletha/no-imperative-timers`),
and the same holds for a proof. So `metrics` prints no duration and has no time budget. The
cumulative counters of `Performance.getMetrics` (`LayoutCount`, `RecalcStyleCount`,
`ScriptDuration`) count from `Performance.enable` on a CDP session that lives for one call: they
read 0 right after a click, and are not printed. Timing metrics (LCP, long tasks) and CPU or
network throttling are not built: they need
a decision on what is stable enough to gate on. Timings are in the trace, for a person to read.

**What the counters include.** Playwright's own instrumentation lives in the page: after one
`click` the fixture page read `JSEventListeners=29` instead of 16 until the next `reload`, and
with a Playwright trace running `Nodes=42` instead of 41. So a budget is set with room above a
measured value, and a drive reads its counters at the same point of the same steps.

**How big a trace is.** The trace of the `drive-web` driver (one click between start and stop)
was 507 to 533 KB on the session `open` started and 852 KB on the attached Chromium; on the
Electron fixture 659 KB. A trace of one minute with ten clicks on the fixture page was 6.6 MB:
about 0.1 MB per second of an idle page, more for a busy one. Nothing commits one: the output
directory `.aletha/.cache/` is git-ignored, the drivers remove their session's directory at the
end, and `aletha evidence artifacts` registers only `artifact: screenshot|video|trace` lines
(`.png`, `.webm`, `.zip`), not `artifact: perf`.

**Why no Chrome DevTools MCP** is answered above for the whole row: Playwright's Chromium API
reaches the `Tracing`, `HeapProfiler` and `Performance` domains, so the performance half needs no
new dependency either.

**Measured** on 2026-11-25 while grooming and again on 2026-11-26, on macOS with
`playwright@1.65.1`: Playwright's headless Chromium (`open`, and `attach` to one started with a
DevTools port) and the Electron reference fixture (`electron@45.4.1`, hidden, `attach`). The
Electron fixture read, after the collection and the same after one and after three reloads:
`Documents=1 Frames=1 JSEventListeners=16 LayoutObjects=31 Nodes=58 Resources=2`. Without the
collection the groomer had read `Documents=2 Nodes=64` there. `stopTracing` without a start answers
`browser.stopTracing: Protocol error (Tracing.end): Tracing is not started`; Aletha then drops its
state entry and names `perf start`.

**Limits.**

- Chromium only, like the rest of `drive web`.
- Every call of a session needs the same `--out`. After `perf start` with one `--out`, a
  `perf start` with another has no state to refuse from: Playwright refuses it, Aletha names
  `close`, and the running trace's file name has moved by then. The later `perf stop` with the
  first `--out` reports `Playwright reported <path> but wrote no file`.
- `perf stop` checks that the file exists, not what is in it; the drivers check the content.
- Not run on Linux yet: `gate-exec` runs the `drive-web` driver there, and no `gate-exec` run has
  driven `perf` since Actions ran jobs again on 2026-12-01 (none ran from 2026-11-23,
  [Actions out of minutes](actions-out-of-minutes.md)).

## HTTP

`aletha drive http` (feature map `drive-http`) sends one request with `node:http` and judges the answer.

- **Loopback.** The target must be `127.0.0.1`, `localhost` or `[::1]`, as for `attach`, or an origin of
  `--allow-origin`. The check runs on the filled URL before any connection and again on every redirect.
  `node:http` without an agent uses no proxy setting and follows nothing by itself.
- **Redirects** are followed as browsers do: a `303`, and a `301` or `302` after a `POST`, becomes a `GET`
  without its body. To another allowed origin no secret header goes along, and a cookie goes to its own
  host only.
- **Secrets.** The output masks the values of `authorization`, `proxy-authorization`, `cookie`,
  `set-cookie`, of each `--secret-header` and of what `--save-secret` kept, wherever they show up, also as
  JSON, a URL or a form writes them, and before a long text is cut. A cookie's value counts from 8 characters on: masking `1` would blank digits
  all over an answer. The runner prints a call's command line, so it hides the same headers there
  (`maskHttpArgs`). A `--body` is shown as given; `--body-file` is the way around it.
- **Numbers** a double would round are read as their text (`parseJson`), here and in `drive db`, so two
  neighbouring ids above 2^53 never compare as equal.
- **Not here:** streaming answers, uploads other than text, client certificates.

## Database

`aletha drive db` (feature map `drive-db`) reads what a request left. It must not be able to write, and it
does not read the SQL to find that out, because a parser of ours would be wrong somewhere.

- **SQLite** through `node:sqlite`, opened with `readOnly`, `PRAGMA query_only` and an authorizer that
  denies all but `SELECT`, column reads, functions and recursion. The first alone let `VACUUM INTO` write a
  new file, the second still left an empty one (measured with Node 24.14, 2026-12-22). The module is loaded
  on first use with `process.getBuiltinModule`: a static import prints an `ExperimentalWarning` for every
  `aletha` command.
- **PostgreSQL** through the `psql` on the `PATH`, so there is no client library to depend on. The query
  reaches the server as a value (`set_config`), and a `DO` block prepares it there inside a `READ ONLY`
  transaction. So neither `psql` reads it (no `\!`, no `:variable`), nor can it end the transaction:
  PostgreSQL refuses transaction commands in `EXECUTE` and a switch to read-write after the first query.
  Tried against `postgres:17` on 2026-12-22: `COMMIT`, `ROLLBACK`, `SET TRANSACTION READ WRITE`,
  `SET LOCAL transaction_read_only`, `DELETE`, a `DO` block with a `COMMIT` and `nextval()`, each through a
  query that closes the subquery early; no row changed. A superuser can still reach files of the server
  (`COPY … TO`), so the URL belongs to a test database.
- **The URL** comes from a variable the caller names and reaches `psql` as `PGHOST`, `PGPASSWORD` and so on,
  so it is in no argument list, no output and no snapshot. The caller's own `PG…` variables are dropped
  (`PGHOSTADDR` would move the connection past the host check), and so are `~/.pgpass` and `~/.psqlrc`.
  Options of the URL are an allowlist (`sslmode`, `sslrootcert`, `application_name`).
- A verify run passes on variables named `ALETHA_DB_…`, and only those, for this driver.

## Terminal

`aletha drive tty` (feature map `drive-tty`) runs a command in a terminal and reads its visible screen.

**Where the terminal comes from.** Node has no PTY. Looked at on 2026-12-22:

| Way                                | Why not, or what it costs                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `node-pty` 1.1.0                   | prebuilt for macOS and Windows only; elsewhere an `install` script compiles it, and CI installs without scripts                              |
| `@lydell/node-pty`                 | has Linux binaries as optional packages, but only as `1.2.0-beta.19`, a republication by a third party                                       |
| **`script`, the system's command** | **taken**: no dependency and no binary; part of macOS and, on Debian and Ubuntu, of the essential `bsdutils`; Alpine needs `util-linux-misc` |

The cost of `script`: no Windows, and a small shell pipeline around it (below). The screen is read by
`@xterm/headless` 6.0.0 (MIT, plain JavaScript, no dependency, no install script), found in the user's
project as Playwright is, and pinned here as a dev dependency of the CLI.

**The holder.** A terminal must outlive the call that started it, so `start` spawns
`packages/cli/src/verify/tty-holder.mjs`, which owns the terminal and the screen and answers later calls on
the Unix socket `tty.sock` in the session's folder (mode 0600). It is a plain file beside the CLI, copied
into the npm package (`tools/package.mjs`), because it loads `@xterm/headless` with an `import()` the
bundle's guard refuses. The vendored judge does not carry it; no gate path drives a terminal. When the
command ends, the holder writes exit code and last screen to `tty-state.json` and ends too; later calls read
that file. It also ends on `close`, on a signal and after 15 idle minutes. A socket's path is limited to
about 100 bytes, so holder and client use it from inside the folder.

**What was measured** on macOS 27 and on Linux (util-linux 2.38 to 2.41), 2026-12-22:

- macOS's `script` refuses a socket as its input (`tcgetattr/ioctl: Operation not supported on socket`),
  which is what Node gives a child, and a named pipe too. A `cat` in front of it makes it a pipe.
- `script`'s exit code is not the command's in every case: after a signal macOS gives the bare signal
  number, and on Linux a Ctrl-C that the command handled gave 130. So a shell inside the terminal reports
  the code on descriptor 3, which the command does not get.
- `stty -f <device>` (macOS) and `stty -F <device>` (Linux) from outside resize the terminal, and the
  program gets its `SIGWINCH`.
- With `NO_COLOR` and `FORCE_COLOR` both set, Node programs print a warning on a terminal; the session
  drops `FORCE_COLOR`.

**Closing.** `ps -t <terminal>` lists the processes of the terminal. They get `SIGHUP` and, after two
seconds, `SIGKILL`; a process that ignores the hang-up is gone as well. The state file names the device
and the shell that leads the terminal, by PID and start time. So `close` also ends the shell's process
group after the holder was killed or the command ended, unless that PID belongs to another process by now. One that started a session of its own
has left the terminal and stays, as with the runner's process groups.

**Limits.** Colours and other attributes are not read. Rows that scrolled off are not either: give the
terminal more rows. Not on Windows.

## Mobile

`aletha drive mobile` (feature map `drive-mobile`) drives an Android app on an emulator with `adb`, which
is the only tool it needs: no server on the device, no test library in the app, no change to the app.

| What                 | Where from                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| the screen           | `uiautomator dump`, Android's accessibility tree as XML                                            |
| a tap, a text, a key | `input tap`, `input text`, `input keyevent`, at the middle of the element a target names           |
| a picture, a colour  | `screencap`, as PNG and as raw pixels                                                              |
| a video              | `screenrecord`, as WebM with the VP8 encoder, so the evidence page plays it as a browser recording |
| what the app logged  | `logcat` of its process since the launch                                                           |
| installing, starting | `pm`, `am start -S -W`                                                                             |

**Why not Maestro, Appium or Espresso.** Maestro and Appium put a server of their own on the device and
need a Java or Node service next to it; Espresso is a library inside the app's own test build. Each
would be a new dependency for what five commands of the platform tools do.

- **An emulator, never a phone.** `attach` takes only a device that says it is an emulator
  (`ro.kernel.qemu` or `ro.boot.qemu`): `--clear` removes an app's data, and a phone holds a person's.
  To lend it one all the same, name it: `attach --allow-device <serial>`. A drive then installs apps there,
  removes their data and records the screen. With several emulators it asks for the name. It starts and stops none.
- **A target** is a whole text or description, `id=<description>`, or a ref of the last `snapshot`, and has
  to name exactly one element. A ref whose element is not there any more is refused: "the screen changed".
  `tap` and `wait` look again until `--timeout` (10 seconds) is over.
- **Quoting.** `adb shell` joins its arguments and hands them to a shell on the device. Every word is
  single-quoted before (`deviceCommand` in `packages/core/src/mobile-device.ts`), so a text with `$`,
  quotes or `;` arrives as typed. `input text` replaces `%s` by a blank whatever the quoting: a text that
  holds one is sent in two pieces.
- **Rest.** `uiautomator` waits until the screen has been still for a second, so `snapshot` needs no
  sleep. `colour` looks until two pictures in a row agree, because a window that opens fades in, which
  the tree does not show. `launch` returns once the app is in front, `press` once the screen rests.
- **Text of the app** never starts a line of the output: `logs` puts `| ` before it, and a name on the
  screen is printed as JSON.

### Setting it up

The Android SDK's command line tools are enough; Android Studio brings the same. On an Apple silicon Mac
(`x86_64` in place of `arm64-v8a` elsewhere):

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$PATH:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator"
sdkmanager "platform-tools" "emulator" "platforms;android-36" "build-tools;36.0.0" \
  "system-images;android-36;default;arm64-v8a"
avdmanager create avd --name aletha --device medium_phone \
  --package "system-images;android-36;default;arm64-v8a"
emulator -avd aletha -no-window -no-audio -no-snapshot -gpu swiftshader_indirect
```

`adb wait-for-device` returns before Android has started; `adb shell getprop sys.boot_completed` prints
`1` then. The image `default` has no Google apps, and its licence is the SDK's own. SDK and image take
about 5 GB. On a busy machine "System UI isn't responding" can stand in front of every app:
`adb shell settings put global hide_error_dialogs 1` keeps such dialogs away.

### Measured facts

On 2026-12-22, macOS on arm64, adb 37.0.1, emulator 37.3.10, Android 16:

- The emulator starts in about 30 seconds. The three journeys of the reference app took 24, 38 and 44
  seconds; a `snapshot` takes 1 to 4.
- `screenrecord` offers WebM, but writes none with its default encoder (`Unable to start muxer`); with
  `c2.android.vp8.encoder` it does, up to 1280 pixels on the longer side. The duration in the file
  counts from the start of the device, not of the recording. `video stop` writes the right one, or a
  player shows hours of nothing.
- `input text` ends with a `NullPointerException` on a character outside ASCII, so `type` refuses it, and
  a tab moves the focus. `KEYCODE_ENTER` reaches an app's editor action twice, down and up: an app that
  does not look at the event adds an entry twice. The reference app did.
- After a key press Android shades the element that has the focus (`#ffffff` becomes `#e0e0e0`) until the
  next tap, in every app and across restarts. A `ScrollView` around the whole screen takes that focus.
- `exec-out` hides the exit code of the device's command, `shell` does not.
- An empty text field reports its hint as its text; the tree has the hint in an attribute of its own, so the two can be told apart.

### Limits

- Android only. An iOS simulator needs Xcode and has no command that prints its accessibility tree; it
  has no driver.
- No scrolling and no gesture but a tap. What is off the screen is not in the tree.
- A recording ends after 170 seconds, as `screenrecord` stops at 180.
- A screen that never rests has no tree: the action fails after its time and says so.
- WebViews and Compose show what they give to accessibility services, no more. Neither was tried.
- **No proof drives an emulator.** `gate-exec` has none, so the proofs that CI repeats are the driver's
  logic against a stub of `adb` (`fixtures/mobile/`), the recorded maps, and that the drives fail without
  the tools. `drive-mobile` and `reference-mobile` run locally; `gate:map-drift` asks for them again when
  the driver or the app changes.
