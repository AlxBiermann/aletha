---
covers:
  - "packages/cli/src/verify/**"
  - "packages/core/src/video-chapters*"
  - "fixtures/drive/web/**"
last_verified: 2026-11-22
status: verified
---

# drive-web

## Sub-features

- `trellis drive web open <url>` starts a headless Chromium session through Playwright CLI
  (`<playwright> cli -s=<session> open <url> --config=<file> --raw`) and prints
  `opened: <url> (session <s>)`. Only http and https URLs; `file:`, `chrome:` or no URL at all
  exits 1 before Playwright runs. The config it writes to `<out>/cli.config.json` names
  `browserName: "chromium"` without a channel (never the machine's Google Chrome),
  `isolated: true` (profile in memory, no logins), `headless: true`, `outputDir`,
  `outputMode: "stdout"`, `timeouts.idle: 900000` and `network.allowedOrigins`: the URL's origin
  plus each `--allow-origin <origin>` (an origin only, no path).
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
- `screenshot [--name <n>]` writes `<out>/<n>.png` (default `screenshot-<k>.png`, one above the
  highest existing) through an absolute `--filename`, and prints `artifact: screenshot <path>`,
  relative to the git top level in POSIX form (absolute when `--out` lies outside it), only once
  the file exists; a refused or file-less screenshot removes the directories it created.
- Options follow the action: `--session <name>` (default `trellis`) and `--name` match
  `^[a-z0-9][a-z0-9-]{0,62}$`; `--out <dir>` defaults to `.trellis/.cache/drive/<session>/` under
  the git top level (the nearest ancestor with `.git`), else under the working directory. An
  unknown action, a missing argument or a bad option value exits 1 without spawning Playwright
  (commander's `error: …` line for the first two).
- Playwright failures exit 1 with exactly one line `drive web: <cause>; <fix>`, never a stack
  trace: a target that matches nothing names `trellis drive web snapshot` (checked first, so a
  target text such as `text=Shop is not open` stays a target failure); a session that is not open
  names `trellis drive web open <url> --session <s>`; a missing browser names
  `pnpm exec playwright install --only-shell --no-remove chromium`; a session of another
  Playwright version names `open`; anything else is Playwright's first `Error:` line. An output
  directory that cannot be created and a `close` answer other than Playwright's two messages are
  one `drive web:` line as well.
- Finding Playwright: `TRELLIS_PLAYWRIGHT` when set (the only candidate), else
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
  Trellis, taken before the card is requested and never below the previous chapter. Prints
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
- Recording state: `<out>/media-state.json` (schema `parseMediaState` in `@trellis/core`) holds
  the running video (name, start time, chapters) and trace (name), written through a temporary
  file and a rename. `open` and `close` remove it, delete a partial file of an unfinished
  recording and print `drive web: discarded the unfinished video "<n>"` (or `trace`) per
  recording; a corrupt state file goes without a word, an empty directory at its path is removed,
  and a non-empty one is never deleted: `open` and `close` then refuse with
  `cannot remove <path> (…); remove it by hand`. Every call of a session needs the same `--out`.
- Media refusals, one `drive web:` line each, exit 1: `video chapter` or `video stop` with no video
  and `trace stop` with no trace name `trellis drive web video start|trace start --session <s>`
  without calling Playwright; a second `video start` or `trace start` names the stop; a blank or
  multi-line title is refused before Playwright runs. When Playwright's answer shows the recording
  is gone (`No videos were recorded.`, `Must start tracing before stopping`, or a session that is
  not open), the state entry is dropped and the line names the start again (or #159's `open` line
  for a closed session). A start Playwright refuses because it already records (state lost, or
  another `--out`) names `close`. A state file that cannot be read names `open`; one that cannot
  be written names `close`; a chapter file that cannot be written names the video and says the
  chapters are lost; a video or trace Playwright reported without a file is
  `Playwright reported <path> but wrote no file`. Suggested commands carry a chosen `--out`
  (shell-quoted when it holds other characters than letters, digits, `_`, `.`, `/` and `-`).

## How to get to it (user POV)

Install the browser once per machine with
`pnpm exec playwright install --only-shell --no-remove chromium`. Serve the app, then from the
repo: `trellis drive web open http://127.0.0.1:5173/`, `trellis drive web snapshot` to see refs,
`trellis drive web fill e3 Ada`, `trellis drive web click e4`, `trellis drive web console`,
`trellis drive web screenshot`, and `trellis drive web close` at the end. For a video:
`trellis drive web video start`, `trellis drive web video chapter "Sign in"` before each part,
`trellis drive web video stop`; for a trace: `trellis drive web trace start`, the actions,
`trellis drive web trace stop`, then `pnpm exec playwright show-trace <zip>`. During development
the command is `node packages/cli/src/bin.ts drive web …`. A user sees one short line per action,
the snapshot YAML, the console list, the artifact lines, or one `drive web:` line that names the
fix.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs drive-web`. It copies
`fixtures/drive/web/` (a heading, a labelled input, a Greet button that writes `Hello, <name>` and
logs `greeted <name>`, a `console.warn` on load) into a `trellis-verify-*` temp directory, serves
it with `node:http` on 127.0.0.1 at port 0 and runs the CLI asynchronously from the repo root with
session `drive-web-<pid>`, printing `<origin>` and `<session>` instead of port and PID. It
asserts: `open` with `PLAYWRIGHT_BROWSERS_PATH` at an empty temp dir exits 1 with the one install
line and leaves no output directory; `open` succeeds; a second `open` reports the stale session;
`snapshot` shows heading, textbox and button refs; `fill <textbox ref> Ada` and `click #greet`
succeed and the next snapshot shows `Hello, Ada`; `console` lists the warning and
`[LOG] greeted Ada`; `screenshot` prints `.trellis/.cache/drive/<session>/screenshot-1.png` and
the file starts with the PNG signature `89 50 4e 47`; `click #missing` exits 1 with one line.
Media: `video chapter`, `video stop` and `trace stop` before any start exit 1 naming the start;
a blank and a two-line chapter title exit 1 with one line before Playwright runs;
`video start` prints `video-1.webm`, a second one exits 1 naming `video stop`; chapter `Greeting`,
`fill #name Grace`, `click #greet`, chapter `Done`; `video stop` prints the video, the chapter file
and both titles; the video starts with `1a 45 df a3` and has DocType `webm`; the chapter file has
schema 1, `video-1.webm`, both titles in order and integer `atMs` that never decrease (no exact
values). `trace start`, a second `trace start` (exit 1 naming `trace stop`), `click #greet`,
`trace stop` prints `trace-1.zip`; the zip starts with `50 4b 03 04` and its central directory
(read with Node builtins) lists `trace.trace`. A `video start` and then `close` prints
`closed: session <session>` and the discard line for `video-2`, leaving neither `video-2.webm` nor
`media-state.json`; `playwright cli list` no longer shows the session; `video stop` and a click
after `close` exit 1 with one line. No durations or byte sizes are printed or asserted. A
`finally` closes the session, stops the server and removes the session's output directory. Unit
tests (`packages/cli/src/verify/drive-web.test.ts`, `drive-web-media.test.ts`, harness
`drive-web-harness.ts`) use a fake Playwright executable through `TRELLIS_PLAYWRIGHT` and never
start a browser; `packages/core/src/video-chapters.test.ts` covers both schemas.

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
  writes no video at all; Trellis therefore decides from its own state file.
- Playwright's `tracing-start`/`tracing-stop` leave a loose `traces/` folder rather than a zip;
  the tracing API through `run-code` writes the zip. The `traces/` folder still appears in the
  output directory.
- `video chapter` blocks while the card shows (about 2 s with Playwright's default duration), and
  `atMs` is measured by Trellis, so offsets are approximate; a short drive's video is about 100 KB
  for 7 s and a trace about 10 KB, all in the git-ignored output directory.
- The unit tests (`drive-web*.test.ts`) spawn the CLI and the fake Playwright for every step and
  run under the suite-wide 60 s timeout of `vitest.config.ts` (#200); they took up to 13 s each
  with four gates on one machine under the gate's worker cap, and 31 s without it.
