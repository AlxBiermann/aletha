---
covers:
  - "packages/cli/src/verify/attach*"
  - "packages/cli/src/verify/drive-options.ts"
  - "packages/cli/src/verify/drive-web*"
  - "packages/cli/src/verify/failure.ts"
  - "packages/cli/src/verify/index.ts"
  - "packages/cli/src/verify/media*"
  - "packages/cli/src/verify/page*"
  - "packages/cli/src/verify/paths*"
  - "packages/cli/src/verify/perf*"
  - "packages/cli/src/verify/playwright.ts"
  - "packages/cli/src/verify/session*"
  - "packages/cli/src/verify/web.ts"
  - "packages/core/src/video-chapters*"
  - "fixtures/drive/web/**"
last_verified: 2026-12-22
status: verified
---

# drive-web

## Sub-features

- `aletha drive web open <url>` starts a headless Chromium session through Playwright CLI
  (`<playwright> cli -s=<session> open <url> --config=<file> --raw`) and prints
  `opened: <url> (session <s>)`. Only http and https URLs; `file:`, `chrome:` or no URL at all
  exits 1 before Playwright runs. The config it writes to `<out>/cli.config.json` names
  `browserName: "chromium"` without a channel (never the machine's Google Chrome),
  `isolated: true` (profile in memory, no logins), `headless: true`, `outputDir`,
  `outputMode: "stdout"`, `timeouts.idle: 900000` and `network.allowedOrigins`: the URL's origin
  plus each `--allow-origin <origin>` (an origin only, no path).
- `aletha drive web attach <endpoint> [--timeout <seconds>]` drives an app that already runs:
  Electron or any other Chromium-based app started with `--remote-debugging-port=<port>`. Aletha
  neither starts nor stops the app. The endpoint is exactly `http://<host>:<port>` with host
  `127.0.0.1`, `localhost` or `[::1]`; any other form (another host, `https:`, no port, a path
  or a trailing slash, a query, a fragment, credentials) exits 1 before any connection with
  `drive web: attach takes a loopback endpoint such as http://127.0.0.1:9222, got "<value>"`.
  `--timeout` is whole seconds from 1 to 600 (default 30), else
  `drive web: --timeout takes whole seconds from 1 to 600, got "<value>"`.
- `attach` waits for a window before Playwright runs, on an event: `GET <endpoint>/json/version`
  names the browser's DevTools socket, which must be `ws:` on the same host and port; on it
  `Target.setDiscoverTargets` reports existing and new targets, and the first one of type `page`
  ends the wait. Both requests go through `node:http` without an agent (`attach-http.ts`, the
  WebSocket client written by hand): no redirect is followed, no proxy setting applies, the
  connection is dropped the moment the wait ends, and an answer, a frame or a message above
  4 MiB, or a message in more than 64 frames, is refused instead of buffered. Refusals, one line
  and exit 1 each, no Playwright call and nothing written:
  `nothing answers at <endpoint>; start the app with --remote-debugging-port=<port> first`;
  `<endpoint> is not a DevTools endpoint: <what>; pass the port the app was started with (--remote-debugging-port)`
  with `<what>` one of `GET /json/version answered <status>`,
  `GET /json/version names no webSocketDebuggerUrl at ws://<host>:<port>`,
  `its DevTools socket failed`, `it refused Target.setDiscoverTargets`;
  `the app at <endpoint> opened no window within <n> s` whenever the deadline passes;
  `the app at <endpoint> closed its DevTools connection before it opened a window; start it again`
  when the app quits meanwhile.
- Then `attach` goes on like `open` (stale session closed with the same line, unfinished
  recordings discarded) with a config of `outputDir` and `outputMode: "stdout"` only, runs
  `<playwright> cli -s=<session> attach --cdp=<socket> --config=<file> --idle-timeout=900000 --raw`
  with the checked socket URL (`ws://<host>:<port>/devtools/browser/<id>`), never the endpoint,
  then one `run-code` that opens a CDP session on the page, sends
  `Emulation.setFocusEmulationEnabled { enabled: true }` and
  `Page.startScreencast { format: "jpeg", maxWidth: 1, maxHeight: 1 }` (#1250), leaves that CDP
  session open and waits for the page's `load` state, and prints `attached: <endpoint> (session <s>)`. A failure of
  either Playwright call closes the session again and removes the config and the empty
  directories. Every other action works on the attached session unchanged; `close` ends the
  session and leaves the app running.
- Session model: each call is a new process. `open` makes Playwright start a detached daemon per
  session; later calls reach it through Playwright's session file under
  `~/Library/Caches/ms-playwright/daemon/` (macOS) or `~/.cache/ms-playwright/daemon/` (Linux),
  keyed by the Playwright install, never in the repo. `close` ends daemon and browser and prints
  `closed: session <s>`, or `closed: session <s> was not open` (exit 0 both). `open` on a session
  that is still open closes it first and prints
  `drive web: closed stale session "<s>" before opening`. A daemon whose caller died ends after
  15 minutes without a command. A failed `open` closes the browser Playwright kept and removes the
  config and every directory it created for it that is still empty.
- Actions on an open session: `click <target>`, `type <text>` (focused element),
  `fill <target> <text>`, `press <key>` print `ok: <action> <args>`; `snapshot` prints the ARIA
  YAML with refs (`- button "Greet" [ref=e4]`); `console [error|warning|info|debug]` prints
  Playwright's list (`[LOG] greeted Ada @ <url>:<line>`). A target is a snapshot ref, a CSS
  selector or a Playwright locator, passed through.
- `reload` runs Playwright's `reload` (it waits for the page's `load` event) and prints
  `ok: reload`: state the page keeps in memory starts again, `localStorage` stays. It takes no
  argument.
- `style <target> <property>` prints the computed value of one CSS property of one element on
  one line without quotes (`rgb(17, 17, 17)`), through
  `<playwright> cli -s=<session> eval '(element) => getComputedStyle(element).getPropertyValue("<property>")' <target> --raw`.
  The function is fixed in `packages/cli/src/verify/page.ts`; only the property name varies in
  it, as a JSON string, and there is no free `eval` action. Refused before any Playwright call,
  one line and exit 1 each: a property that does not match `^-{0,2}[a-z][a-z0-9-]*$`
  (`drive web: style takes a CSS property name such as background-color, got "<value>"`), and a
  target that is empty or starts with `-`
  (`drive web: style takes a snapshot ref, CSS selector or locator as target, got "<value>"`);
  both print the refused value as a JSON string, so a control character in it is escaped.
  Refused after it: an empty value, which is what a property the element does not have and an
  unset custom property give (`drive web: <target> has no computed value for "<property>"`); a
  target that matches nothing (the line that names `snapshot`); an answer whose first line is no
  JSON string (as `close` names one: `drive web: unexpected answer from`, the call
  `playwright cli eval` in backticks, that first line in quotes, then
  `Aletha expects Playwright 1.65.1`). Only the first line is read: the child's stderr (a Node
  warning) follows the value in what Aletha captures. A line break inside a value (a custom
  property may hold one) is printed as a space.
- `screenshot [--name <n>]` writes `<out>/<n>.png` (default `screenshot-<k>.png`, one above the
  highest existing) through an absolute `--filename`, and prints `artifact: screenshot <path>`,
  relative to the base directory (below; with `--out` the git top level, or the working directory outside
  git) in POSIX form (absolute when `--out` lies outside it), only once
  the file exists; a refused or file-less screenshot removes the directories it created.
- Options follow the action: `--session <name>` (default `aletha`) and `--name` match
  `^[a-z0-9][a-z0-9-]{0,62}$`; `--out <dir>` defaults to `.aletha/.cache/drive/<session>/` under
  the base directory: the state root (`stateRoot`) of the git top level (the nearest ancestor with
  `.git`), which is the top level itself when it holds `.aletha/policy.json`, when the repository
  has no local folder with a policy, or when git does not take that folder for a work tree's top
  (an empty `.git`, or one git skips for an outer repository), and the
  repository's local folder (`<ALETHA_HOME or ~/.aletha>/<name>-<8 hex>`) in local mode, so no
  `.aletha/` folder appears in the work tree; outside git the working directory. A relative
  `ALETHA_HOME` in a repository without its own policy exits 1 with
  `drive web: ALETHA_HOME must be an absolute path, got "<value>"` before Playwright runs; an
  `--out` with a control character (a line break among them) is refused with
  `drive web: --out takes a path without control characters, got "<value>"`, since the paths below
  it are printed one per line (#766). An unknown action, a missing argument or a bad option value
  exits 1 without spawning Playwright (commander's `error: …` line for the first two).
- Playwright failures exit 1 with exactly one line `drive web: <cause>; <fix>`, never a stack
  trace: a target that matches nothing names `aletha drive web snapshot` (checked first, so a
  target text such as `text=Shop is not open` stays a target failure); a session that is not open
  (closed, or its attached app quit) names both ways back,
  `aletha drive web open <url> --session <s>` and `aletha drive web attach <endpoint> --session <s>`,
  and so does a session of another Playwright version; a missing browser names
  `pnpm exec playwright install --only-shell --no-remove chromium`; anything else is Playwright's
  first `Error:` line. An output directory that cannot be created and a `close` answer other than
  Playwright's two messages are one `drive web:` line as well.
- Finding Playwright: `ALETHA_PLAYWRIGHT` when set (the only candidate), else
  `node_modules/.bin/playwright` in the working directory or an ancestor, else in an ancestor of
  the CLI's own file. None: exit 1 before writing anything, naming the paths tried,
  `pnpm add -D playwright@1.65.1` and the browser install.
- The child environment drops `PLAYWRIGHT_MCP_*`, `PLAYWRIGHT_CLI_SESSION`, every inherited
  `PWTEST_*` hook and `FORCE_COLOR`, adds `NO_COLOR=1` and `NO_UPDATE_NOTIFIER=1`, and points
  `PWTEST_CLI_GLOBAL_CONFIG` at the output directory, so the user's
  `~/.playwright/cli.config.json` is not merged.
- `video start [--name <n>]` records the page through `video-start <absolute path>` into
  `<out>/<n>.webm` (default `video-<k>`, one above the highest `video-<n>.webm`), removing an older
  file of that name and its chapter file first, and prints `recording: video <path>`. The video is
  WebM (EBML, DocType `webm`), VP9 at 25 fps, frames fitted into 800x800 (800x450 for the default
  viewport), encoded by Playwright's own FFmpeg that the browser install brings.
- `video chapter <title>` (one non-blank line) runs `video-chapter <title>`, which burns a
  full-screen title card into the frames and blocks while it shows, and records
  `{ "title", "atMs" }`: milliseconds since `video start` on the clock of the machine running
  Aletha, taken before the card is requested and never below the previous chapter. Prints
  `ok: video chapter <title>`.
- `video stop` runs `video-stop`, checks the file exists, writes `<out>/<n>.chapters.json`
  (`{ "schema": 1, "video": "<n>.webm", "chapters": [{ "title", "atMs" }] }`, validated by
  `parseVideoChapters` in `packages/core/src/video-chapters.ts`) and prints
  `artifact: video <path>`, `chapters: <path>` and `chapter: <title>` per chapter, no times.
- `trace start [--name <n>]` runs `run-code` with
  `page.context().tracing.start({ screenshots: true, snapshots: true })` and prints
  `recording: trace <path>`; `trace stop` runs `tracing.stop({ path })` with the absolute
  `<out>/<n>.zip` (default `trace-<k>`), checks the file exists and prints `artifact: trace <path>`.
  The zip holds `trace.trace`, `trace.network`, `trace.stacks` and screencast frames;
  `playwright show-trace <zip>` opens it.
- `perf start [--name <n>]` starts Chrome's own performance trace of the page (CDP `Tracing`)
  through `run-code` with `page.context().browser().startTracing(page, { path: "<file>" })` and
  prints `recording: perf <path>`; `perf stop` runs `browser().stopTracing()`, checks the file
  exists and prints `artifact: perf <path>`. The file is `<out>/<n>.json` (default `perf-<k>`, one
  above the highest `perf-<n>.json`; an older file of the name is removed first):
  `{ "traceEvents": […], "metadata": {…} }`, which Chrome DevTools' Performance panel loads. The
  path is absolute, built from the output directory and the checked name, and enters the function
  as a JSON string; `--name media-state` is refused before Playwright runs
  (`drive web: --name "media-state" would write the perf over the session's state file media-state.json; pass another --name`).
  It runs next to a video and a Playwright trace, and on a session started by `attach`.
- `metrics [--max <Name>=<n>]…` runs one fixed `run-code` function that opens a CDP session on
  the page, sends `HeapProfiler.collectGarbage`, `Performance.enable` and
  `Performance.getMetrics`, and detaches the session. It prints one line `<Name> <value>` for each
  of `Documents`, `Frames`, `JSEventListeners`, `LayoutObjects`, `Nodes`, `Resources`,
  `JSHeapUsedSize`, `JSHeapTotalSize`, in this order, read from the first line of the answer. Each
  `--max` (repeatable) is a budget: a counter above it still prints all lines and exits 1 with
  `drive web: metric over --max: Nodes is 51 (max 10)` (several joined with `, `, in the order
  given); a counter equal to its budget passes. Refused before Playwright is looked up, one line
  each, nothing read: a value that is not `Name=number` with a whole number of up to 15 digits
  (`drive web: --max takes Name=number, e.g. Nodes=1500, got "<value>"`, the value as a JSON
  string); `JSHeapTotalSize`
  (`drive web: --max takes no budget for JSHeapTotalSize (what V8 reserved, not what the page holds); budget JSHeapUsedSize`);
  any other name
  (`drive web: --max names no counter "<name>"; the counters that take a budget are Documents, Frames, JSEventListeners, LayoutObjects, Nodes, Resources, JSHeapUsedSize`).
  No counter name and no `--max` value is sent to Playwright. An answer without all eight
  counters is refused
  (`drive web: unexpected answer from`, the call `playwright cli run-code` in backticks,
  `no counter <names> in "<first 80 characters>"; Aletha expects Playwright 1.65.1`).
- Recording state: `<out>/media-state.json` (schema `parseMediaState` in `@aletha/core`) holds
  the running video (name, start time, chapters), trace (name) and perf trace (name), written
  through a temporary file and a rename. `open`, `attach` and `close` remove it, delete a partial
  file of an unfinished recording and print `drive web: discarded the unfinished video "<n>"` (or
  `trace`, or `perf`) per recording; a corrupt state file goes without a word, an empty directory
  at its path is removed, and a non-empty one is never deleted: `open` and `close` then refuse
  with `cannot remove <path> (…); remove it by hand`. Every call of a session needs the same
  `--out`.
- Media refusals, one `drive web:` line each, exit 1: `video chapter` or `video stop` with no
  video, `trace stop` with no trace and `perf stop` with no perf trace name
  `aletha drive web video start|trace start|perf start --session <s>`
  without calling Playwright; a second `video start`, `trace start` or `perf start` names the stop
  without calling Playwright; a blank or
  multi-line title is refused before Playwright runs. When Playwright's answer shows the recording
  is gone (`No videos were recorded.`, `Must start tracing before stopping`,
  `Tracing is not started` for a perf trace, or a session that is
  not open), the state entry is dropped and the line names the start again (or the not-open line
  for a closed session). A start Playwright refuses because it already records (state lost, or
  another `--out`; for a perf trace `Cannot start recording trace while already recording trace`)
  names `close`. A state file that cannot be read names `open`; one that cannot
  be written names `close`; a chapter file that cannot be written names the video and says the
  chapters are lost; a video, trace or perf trace Playwright reported without a file is
  `Playwright reported <path> but wrote no file`. Suggested commands carry a chosen `--out`
  (shell-quoted when it holds other characters than letters, digits, `_`, `.`, `/` and `-`).

## How to get to it (user POV)

Install the browser once per machine with
`pnpm exec playwright install --only-shell --no-remove chromium`. Serve the app, then from the
repo: `aletha drive web open http://127.0.0.1:5173/`, `aletha drive web snapshot` to see refs,
`aletha drive web fill e3 Ada`, `aletha drive web click e4`, `aletha drive web console`,
`aletha drive web screenshot`, and `aletha drive web close` at the end. For a video:
`aletha drive web video start`, `aletha drive web video chapter "Sign in"` before each part,
`aletha drive web video stop`; for a trace: `aletha drive web trace start`, the actions,
`aletha drive web trace stop`, then `pnpm exec playwright show-trace <zip>`. For a performance
claim: `aletha drive web perf start`, the actions, `aletha drive web perf stop`, then load the
JSON file in Chrome DevTools (Performance panel, "Load profile…"); and
`aletha drive web metrics --max Nodes=1500 --max JSEventListeners=200`, which prints the counters
and exits 1 when one is above its budget. For an Electron app:
start it with `--remote-debugging-port=<port>` (it prints
`DevTools listening on ws://127.0.0.1:<port>/…` on stderr), run
`aletha drive web attach http://127.0.0.1:<port>`, then
the same actions; `aletha drive web close` ends the session, the app keeps running and is
stopped by whoever started it. During development the command is
`node packages/cli/src/bin.ts drive web …`. A user sees one short line per action, the snapshot
YAML, the console list, the artifact lines, or one `drive web:` line that names the fix.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs drive-web`. It copies
`fixtures/drive/web/` (a heading, a labelled input, a Greet button that writes `Hello, <name>` and
logs `greeted <name>`, a `console.warn` on load, a `Count: <n>` button that counts its clicks in
memory, and a `Dark mode` checkbox kept under the `localStorage` key `dark-mode` that gives `body`
the background `rgb(17, 17, 17)`) into an `aletha-verify-*` temp directory, serves
it with `node:http` on 127.0.0.1 at port 0 and runs the CLI asynchronously from the repo root with
session `drive-web-<pid>`, printing `<origin>` and `<session>` instead of port and PID. It
asserts: `open` with `PLAYWRIGHT_BROWSERS_PATH` at an empty temp dir exits 1 with the one install
line and leaves no output directory; `reload` on the session that was never opened exits 1 with
the not-open line; `open` succeeds; a second `open` reports the stale session;
`snapshot` shows heading, textbox and button refs; `fill <textbox ref> Ada` and `click #greet`
succeed and the next snapshot shows `Hello, Ada`; `console` lists the warning and
`[LOG] greeted Ada`; `screenshot` prints `.aletha/.cache/drive/<session>/screenshot-1.png` and
the file starts with the PNG signature `89 50 4e 47`; `click #missing` exits 1 with one line.
Reload and style, before the screenshot: `style body background-color` prints `rgba(0, 0, 0, 0)`;
after `click #count` and `click #dark` the snapshot shows `button "Count: 1"` and
`checkbox "Dark mode" [checked]` and `style` prints `rgb(17, 17, 17)`; `press F5` prints
`ok: press F5` and the snapshot still shows `Count: 1`; `reload` prints `ok: reload`; the snapshot
shows `button "Count: 0"` and `checkbox "Dark mode" [checked]`; `style` prints `rgb(17, 17, 17)`
again; `style 'role=heading[name="Greeter"]' display` prints `block`. Exit 1 with one line each:
the properties `background color`, `color;fetch(1)` and `color"+alert(1)+"` (the property line,
before Playwright runs); `style "#missing" color` (names `snapshot`); `style body no-such-prop`
(the no-value line); a target made of quotes, a backtick and a statement that would set
`data-pwned` on `body` (Playwright's `is not a valid target`), after which
`style "body[data-pwned]" color` matches no element: nothing ran as script.
Media: `video chapter`, `video stop` and `trace stop` before any start exit 1 naming the start;
a blank and a two-line chapter title exit 1 with one line before Playwright runs;
`video start` prints `video-1.webm`, a second one exits 1 naming `video stop`; chapter `Greeting`,
`fill #name Grace`, `click #greet`, chapter `Done`; `video stop` prints the video, the chapter file
and both titles; the video starts with `1a 45 df a3` and has DocType `webm`; the chapter file has
schema 1, `video-1.webm`, both titles in order and integer `atMs` that never decrease (no exact
values). `trace start`, a second `trace start` (exit 1 naming `trace stop`), `click #greet`,
`trace stop` prints `trace-1.zip`; the zip starts with `50 4b 03 04` and its central directory
(read with Node builtins) lists `trace.trace`. Perf: `perf stop` before any start exits 1 naming
`perf start`; `perf start` prints `perf-1.json`; a second `perf start --name other` exits 1
naming `perf stop`; `click #greet`; `perf stop` prints `artifact: perf` with `perf-1.json`; the
file parses as JSON, its `traceEvents` is a non-empty array and holds an `EventDispatch` event
whose `args.data.type` is `click`, and there is no `other.json`; `perf start --name ../outside`
and `--name media-state` exit 1 with one line each. Metrics: after a `reload`, `metrics` prints
the eight names in order with a whole number each; after another `reload` a second read prints
the same six object counters (`Documents` to `Resources`); `metrics --max Nodes=100000` exits 0;
`metrics --max Nodes=1` exits 1 and its last line is the over-budget line with the number its
own `Nodes` line printed; `--max Nodes`, `--max --filename=pwned.json=1`, `--max Bogus=1` and
`--max JSHeapTotalSize=1` exit 1 with one line each, no counter printed. Every counter value is
shown as `<n>`. A `video start`, a `perf start` and then `close` prints
`closed: session <session>` and the discard lines for `video-2` and `perf-2`, leaving neither
`video-2.webm` nor `media-state.json` (a perf trace has no partial file to leave: Playwright
writes it on `perf stop` only; the unit test covers the removal of a file of that name);
`playwright cli list` no longer shows the session; `video stop` and a click
after `close` exit 1 with one line. Attach: the driver starts Playwright's own headless Chromium
through the `playwright` package of the root install
(`chromium.launchPersistentContext(<temp profile>, { args: ["--remote-debugging-port=0"] })`),
reads the port from the first line of `<profile>/DevToolsActivePort` (when it is not there yet,
checking again on every `fs.watch` event and every 50 ms for at most 10 s: on macOS a file written
just after `watch()` returns fires no event), loads the fixture page in its page and prints the
endpoint as `<endpoint>`. `attach <endpoint>` prints `attached: <endpoint> (session <session>)`;
`snapshot` shows the heading; `fill #name Ada` and `click #greet` make the next snapshot show
`Hello, Ada`;
`console` lists `[LOG] greeted Ada`; `screenshot --name attached` writes a PNG; `close` prints
`closed: session <session>`, and the browser the driver started is still connected with
`Hello, Ada` in its page. Then, exit 1 with one line each: a click names `open` and `attach`;
with every page of the browser closed, `attach <endpoint> --timeout 1` prints the no-window line;
`attach <origin>` (the fixture's page server) prints the not-a-DevTools-endpoint line with
`GET /json/version answered 404`; after the driver closed the browser, `attach <endpoint>` prints
the nothing-answers line with the port as `<port>`. In the attached session, before the fill,
`style body background-color` prints `rgba(0, 0, 0, 0)`, `reload` prints `ok: reload` and
`perf start --name attached` prints `attached.json`; after the click `perf stop` prints the
artifact line, the file holds the click's `EventDispatch`, and `metrics --max Nodes=1` exits 1
with the over-budget line that names the count of its `Nodes` line. Local mode, last: in a temp
git repository without Aletha files (one commit, no remote) whose local folder under a temp
`ALETHA_HOME` holds the policy of `fixtures/policy/valid`, `open` and `screenshot` run from the
repository with `ALETHA_HOME` set; the screenshot prints
`.aletha/.cache/drive/<session>/screenshot-1.png`, the PNG lies under the local folder at that
path, the repository has no `.aletha/` folder and its `git status --porcelain` is empty; the
session is closed from the repository. No
durations, byte sizes or counter values are printed or asserted. A `finally` closes the session and the browser,
stops the server and removes the session's output directory; the runner removes the temp profile.
Unit tests
(`packages/cli/src/verify/drive-web.test.ts`, `drive-web-media.test.ts`, `attach.test.ts`,
`page.test.ts` for `reload` and `style`, `perf.test.ts` for `perf start|stop` and `metrics`,
`paths.test.ts` for the base directory in temp git repositories with a temp `ALETHA_HOME`,
harness
`drive-web-harness.ts`) use a fake Playwright executable through `ALETHA_PLAYWRIGHT` and, for
`attach`, a fake DevTools endpoint (`node:http`, the WebSocket upgrade done by hand), and never
start a browser; the fake fails a second `startTracing` and a `stopTracing` without a start with
Playwright's two errors and answers the counter read with a fixed list;
`packages/core/src/video-chapters.test.ts` covers both schemas.

## Gotchas

- Playwright keeps the browser when only the navigation of `open` fails (an unreachable or unsafe
  port such as 9 answers `net::ERR_UNSAFE_PORT`); `open` therefore closes the session itself on
  failure. Before that fix a failed `open` left a daemon running for up to the idle timeout.
- Playwright resolves `screenshot --filename` against the working directory, not `outputDir`;
  every path handed over is absolute.
- Without `--raw`, Playwright prints timestamps, PIDs and links to `page-*.yml` files; with it,
  actions print nothing and `snapshot` prints only the YAML. `outputDir` still collects
  `console-*.log` and `page-*.yml` files; they stay in the git-ignored output directory.
- A failed action (a missing target) keeps the session open on purpose so the caller can retry;
  end every drive with `close`, also on failure.
- The driver runs the CLI with `spawn`, not `spawnSync`: the page server lives in the same process
  and a blocking call would stop it from answering the browser.
- Playwright CLI 1.65.1 answers `video-chapter` and `video-stop` without a recording with exit 0
  (`Chapter '<t>' added.`, `No videos were recorded.`), and closing a session while it records
  writes no video at all; Aletha therefore decides from its own state file.
- Playwright's `tracing-start`/`tracing-stop` leave a loose `traces/` folder rather than a zip;
  the tracing API through `run-code` writes the zip. The `traces/` folder still appears in the
  output directory.
- Measured 2026-11-25 with Playwright 1.65.1 against the Electron 45.4.1 reference fixture started
  hidden: Chromium prints `DevTools listening` before Electron opens its window (with the window
  held back by 4 s the line came after 1.6 s and the page target 4 s after it), and Playwright's
  `attach` against an app without a page exits 1 with
  `Error: Protocol error (Target.createTarget): Not supported` and leaves a session behind. So
  `attach` waits for the page target first. Playwright's own Chromium supports `createTarget`:
  attached to it without a page, Playwright opens `about:blank` instead of failing.
- In a window that is not shown, one `screenshot` stops every later screencast frame: a trace
  recorded after it held 0 JPEG frames and the video was 1530 bytes, against 7 frames and 62 KB
  without a screenshot. With `Emulation.setFocusEmulationEnabled` on in an open CDP session both
  recorded normally (8 or 9 frames, 62 to 74 KB, 5 of 5 runs); after `detach()` on that CDP
  session it was 0 frames and 1530 bytes again. `attach` therefore never detaches it.
- Without Aletha's checks Playwright's `attach` waits 30 s on a plain HTTP server and then prints
  a multi-line `TimeoutError`, and prints a multi-line `connect ECONNREFUSED` object when nothing
  listens. Chromium listens on `127.0.0.1` only: `http://[::1]:<port>` passes the form check and
  then gets the nothing-answers line; `http://localhost:<port>` works.
- Playwright is handed the socket URL because, given the `http:` endpoint, it asks
  `<endpoint>/json/version/` again, follows a redirect there and connects to whatever socket the
  answer names (review of #457: a second listener got Playwright's request and upgrade). With
  the `ws:` URL the endpoint saw one `GET` and two upgrades, the other listener nothing. It also
  attaches with `HTTP_PROXY` set, where the `http:` form failed after 30 s. Not covered:
  Playwright follows one redirect on its own WebSocket upgrade (read in its bundled source).
- When the app quits while `attach` waits, the DevTools socket ends (Node's `WebSocket` saw an
  error and close code 1006, SIGTERM and SIGKILL alike). Node's `WebSocket` cannot drop a
  connection: against a server that never answered the close frame a client was still alive after
  8 s. Hence the hand-written client, which destroys the socket: with `--timeout 2` against such
  a server `attach` ended 3.3 s after its start.
- `attach` and `open` share `startSession` (`session-start.ts`); `attach` is the one action that
  waits on an event, so `runWebAction` is async. Its deadline is one `AbortSignal.timeout`: when
  it passes during the HTTP request the line is the no-window line too.
- `video chapter` blocks while the card shows (about 2 s with Playwright's default duration), and
  `atMs` is measured by Aletha, so offsets are approximate; a short drive's video is about 100 KB
  for 7 s and a trace about 10 KB, all in the git-ignored output directory.
- `press F5` is accepted (`ok: press F5`, exit 0) and reloads nothing in the headless browser, and
  a second `open` starts a new empty profile (`isolated: true`), so `localStorage` is gone: only
  `reload` shows that a setting survives a reload.
- After a `reload` the snapshot's refs carry a frame prefix (`e4` became `f1e4`, `f2e4` after the
  second reload) and a ref from before it is refused
  (`Ref e2 not found in the current page snapshot`): take a new snapshot, or use selectors and
  locators, which stay.
- `style` needs `--` before a property or target that starts with `-`, and the options before
  it: `aletha drive web style --session s -- body --accent`. Without it commander answers
  `error: unknown option '--accent'`. After `--` a target that starts with `-` reaches Aletha,
  which refuses it: handed on, Playwright took `--filename=<path>` as `eval`'s own option
  (measured: with a target besides it, it wrote the value into that file).
- Measured 2026-11-25 by hand on the hidden Electron 45.4.1 reference fixture through `attach`:
  `reload` printed `ok: reload`, `Count: 1` became `Count: 0` and `Dark mode` stayed checked;
  that app paints its root element, so `style body background-color` stayed `rgba(0, 0, 0, 0)`
  and `style html background-color` printed `rgb(26, 26, 26)` before and after the reload. Read
  the colour from the element the app's CSS rule names. No driver repeats this.
- The unit tests (`drive-web*.test.ts`) spawn the CLI and the fake Playwright for every step and
  run under the suite-wide 60 s timeout of `vitest.config.ts` (#200); they took up to 13 s each
  with four gates on one machine under the gate's worker cap, and 31 s without it.
- Measured 2026-11-25 and again 2026-11-26 (Playwright 1.65.1): a second
  `browser.startTracing(page, { path })` is refused with
  `Cannot start recording trace while already recording trace.`, but Playwright has taken the
  refused call's path by then: `stopTracing` wrote the running trace to the second file name and
  nothing to the first. So `perf start` is refused from Aletha's own state, before Playwright is
  called. With another `--out` there is no state to refuse from: the line names `close`, the
  trace's file name has moved, and `perf stop` with the first `--out` then reports
  `Playwright reported <path> but wrote no file`.
- Chromium's counters include garbage that is not collected yet. Measured 2026-11-26 on the
  fixture page: a fresh `open` read `Documents=4 Frames=4 Nodes=55`, after two `reload`
  `Documents=5 Nodes=135`; with `HeapProfiler.collectGarbage` first, every read gave
  `Documents=1 Frames=1 JSEventListeners=16 LayoutObjects=24 Nodes=41 Resources=0` (18 reads in
  three fresh sessions, after reloads, and 6 reads with 40 busy processes, 1-minute load up to
  31). `JSHeapUsedSize` was 1491384 in five of six reads per fresh session and 1498100 in the
  sixth, under load too; `JSHeapTotalSize` read 2179072, 2441216 and 2703360 for the same page,
  which is why it takes no budget.
- Playwright's instrumentation is in the counters: after one `click`, `JSEventListeners` read 29
  instead of 16 until the next `reload`; with a Playwright trace running, `Nodes` read 42 instead
  of 41. Read the counters at the same point of the same steps and leave room in a budget.
- The cumulative counters of `Performance.getMetrics` (`LayoutCount`, `RecalcStyleCount`,
  `ScriptDuration`) count from `Performance.enable` on a CDP session that lives for one call:
  they read 0 right after a click and are not printed. `metrics` has no timing and no time budget.
- A perf trace of one click was 507 to 533 KB on an opened session, 852 KB on the attached
  headless Chromium and 659 KB on the Electron fixture; one minute with ten clicks was 6.6 MB.
  The files stay in the git-ignored output directory, which the driver removes, and
  `aletha evidence artifacts` registers `screenshot`, `video` and `trace` lines only, so no perf
  trace reaches the evidence folder.
- A perf trace that runs when `close` ends an attached session ends with the connection: after
  `close`, a new `attach` and `perf start` recorded again (headless Chromium and the Electron
  fixture, 2026-11-26).
- `metrics --max` takes its value as the next argument even when it starts with `-`
  (`--max --filename=x=1` is refused as a value, not read as an option).
- `packages/cli/src/verify/index.ts` registers every driver under `aletha drive`: a new one drifts this map
  too.
