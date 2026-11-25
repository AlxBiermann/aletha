## Summary

Ticket #457 (V-2) asked for the one action an Electron app needs: `aletha drive web attach`. It attaches the existing web driver to an app that already runs with `--remote-debugging-port`, over CDP, through the pinned Playwright 1.65.1 and with no new dependency. After `attach`, `click`, `type`, `fill`, `press`, `snapshot`, `screenshot`, `console`, `video`, `trace` and `close` work on the app as they do on a web page. Aletha never starts or stops the app. Agent paths only.

## Changes

- New action `aletha drive web attach http://127.0.0.1:9222 [--timeout 30] [--session s] [--out dir]`; it prints `attached: http://127.0.0.1:9222 (session s)`. `close` ends the session and leaves the app running.
- Only `http://` plus `127.0.0.1`, `localhost` or `[::1]` plus a port is accepted, and the DevTools socket the app names must be on the same host and port. Anything else exits 1 before any connection with `drive web: attach takes a loopback endpoint such as http://127.0.0.1:9222, got "…"`.
- `attach` waits for the app's window on a DevTools event with `--timeout` (1 to 600 s) as the deadline; no sleep, no polling. Exit 1 with one line each: `nothing answers at …`, `… is not a DevTools endpoint: …`, `the app at … opened no window within 30 s`, `the app at … closed its DevTools connection before it opened a window; start it again`.
- After attaching, focus emulation is switched on in a CDP session that stays open, so a video or trace of a window that is not shown keeps its frames after a screenshot.
- The line for a session that is not open (and the one for a session of another Playwright version) now names both ways back: `aletha drive web open` and `aletha drive web attach`.
- `open` and `attach` share one start routine (`packages/cli/src/verify/session-start.ts`); `open` behaves as before.
- The `drive-web` driver and feature map have an attach part against Playwright's own headless Chromium, with the three refusals; 10 unit tests use a fake DevTools endpoint and never start a browser.
- New `docs/architecture/drive.md` (one index line): who owns the app's process, the loopback rule, why no Chrome DevTools MCP, the measured facts.

## After merge

none

## Risks and deviations

- The ticket text was tightened before `start`, as the orchestrator asked: the refusal for an endpoint that answers but is not CDP, the line for an app that quits during the wait, and P1's pattern now holds all three refusal lines of the driver.
- Not in the ticket: the Playwright-version line names `attach` too (the ticket named only the not-open line); the deadline line is also printed when the deadline passes during the HTTP request; an endpoint with a trailing slash is refused, like any path.
- Measured by me on macOS with Playwright 1.65.1 and the Electron 45.4.1 reference fixture started hidden (scripts outside the repository, `/tmp/t457-lab/`): Playwright's own `attach` before the window exists exits 1 with `Target.createTarget: Not supported` and leaves a session; the page target arrives as an event 4 s later when the window is held back 4 s; after one screenshot a trace has 0 frames and the video 1530 bytes, with focus emulation 8 or 9 frames and 62 to 74 KB in 5 of 5 runs, after `detach()` 0 frames again. The new command ran against that Electron app: attach while the window was 3 s away, snapshot, screenshot, trace with 7 frames, video of 56 KB, close with the app still running, and the three refusals.
- No proof runs Electron: P1 drives Playwright's headless Chromium, which needs no Electron install. The Electron reference skill (#377) is the first committed run against Electron.
- Playwright's own Chromium does not fail without a window (it opens `about:blank`), so in P1 the no-window case is refused by Aletha's wait alone.
- The performance half of the V-2 row (DevTools performance profiles) is not built; `trace` is Playwright's trace. #12 stays open for it.
- Focus emulation covers the one page Playwright attaches to; a second window was not measured.
- Node's `WebSocket` cannot drop a connection: a local server that completes the handshake and never answers the close frame keeps the `attach` process alive after its result line. Chromium closes at once.
- The line for an unreadable `media-state.json` still names only `open`.
- The driver file `.agents/skills/verify-aletha/drivers/drive-web.mjs` is 560 lines (408 before). The ratchet judges `packages/` and `tools/` only, and `drivers/` takes one file per feature, so it was not split.
- Not ticketed: none of the points above is a defect I reproduced or blocks an MVP requirement.

## Untested until merge

- Linux: P1's attach part (headless shell with `--remote-debugging-port=0`, the `DevToolsActivePort` file) and the unit tests' hand-written WebSocket endpoint ran on macOS only. One test attaches through `http://localhost:` and needs `localhost` to resolve to a loopback address on the runner.
- Electron on Linux (it needs a display there); nothing in this PR starts Electron.
- `gate-exec` re-running the proofs: no Actions job starts before 2026-12-01.
