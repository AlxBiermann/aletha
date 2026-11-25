## Summary

Ticket #457 (V-2) asked for the one action an Electron app needs: `aletha drive web attach`. It attaches the existing web driver to an app that already runs with `--remote-debugging-port`, over CDP, through the pinned Playwright 1.65.1 and with no new dependency. After `attach`, `click`, `type`, `fill`, `press`, `snapshot`, `screenshot`, `console`, `video`, `trace` and `close` work on the app as they do on a web page. Aletha never starts or stops the app. Agent paths only.

## Changes

- New action `aletha drive web attach http://127.0.0.1:9222 [--timeout 30] [--session s] [--out dir]`; it prints `attached: http://127.0.0.1:9222 (session s)`. `close` ends the session and leaves the app running.
- The endpoint must be `http://` plus `127.0.0.1`, `localhost` or `[::1]` plus a port and nothing else; any other form exits 1 before any connection with `drive web: attach takes a loopback endpoint such as http://127.0.0.1:9222, got "…"`.
- `attach` waits for the app's window on a DevTools event with `--timeout` (1 to 600 s) as the deadline; no sleep, no polling. Exit 1 with one line each: `nothing answers at …`, `… is not a DevTools endpoint: …` (also when the app names a socket on another host or port, or answers with a redirect), `the app at … opened no window within 30 s`, `the app at … closed its DevTools connection before it opened a window; start it again`.
- Aletha's two requests to the app use `node:http` directly (`packages/cli/src/verify/attach-http.ts`, with a small WebSocket client written by hand): no redirect is followed, no proxy setting applies, the connection is dropped when the wait ends, and an answer above 4 MiB or a message in more than 64 frames is refused instead of buffered. Playwright is then handed the socket URL that was checked, not the endpoint.
- After attaching, focus emulation is switched on in a CDP session that stays open, so a video or trace of a window that is not shown keeps its frames after a screenshot.
- The line for a session that is not open (and the one for a session of another Playwright version) now names both ways back: `aletha drive web open` and `aletha drive web attach`.
- `open` and `attach` share one start routine (`packages/cli/src/verify/session-start.ts`); `open` behaves as before.
- The `drive-web` driver and feature map have an attach part against Playwright's own headless Chromium, with the three refusals; 13 unit tests use a fake DevTools endpoint and never start a browser. New `docs/architecture/drive.md` (one index line).

## After merge

none

## Risks and deviations

- The ticket text was tightened before `start`, as the orchestrator asked: the refusal for an endpoint that answers but is not CDP, the line for an app that quits during the wait, and P1's pattern now holds all three refusal lines of the driver.
- Changed in review, and the ticket's Goal text was edited to match (the proof criteria are unchanged): the ticket had Playwright attach with `--cdp=` and the `http:` endpoint. Given that, Playwright asks `/json/version/` a second time, follows a redirect there and connects to whatever socket the answer names; the reviewer reproduced it with a second listener. Playwright now gets the `ws:` URL Aletha checked; with it the second listener saw nothing.
- Also changed in review: the ticket named Node's global `fetch` and `WebSocket`. Node's `WebSocket` waits for the peer's close frame (a client was still alive 8 s after `close()` against a silent server), so the wait uses a hand-written client on `node:http` that drops the connection; against such a server `attach --timeout 2` ended after 3.3 s. Four review rounds hardened that client against a hostile local server (size and fragment limits, a flood of empty fragments that had kept the deadline from firing).
- Two review nits are left as they are: such a server can still make the wait hold up to about 256 MiB until `--timeout` (64 fragments, each next to a 4 MiB ping), and one code comment lists the refusals of an open socket incompletely.
- `main` was merged before the push (`09e3d7c`). One conflict, in the shared index `docs/architecture.md`: this ticket and the `aletha init` ticket each added a line after `verify-skill.md`. Both lines are kept, `drive.md` first; a fifth review round approved the merge without findings.
- Not covered by the loopback rule: Playwright follows one redirect on its own WebSocket upgrade (read in the bundled `playwright-core@1.65.1`, not run). A server on the loopback port that answers Aletha's upgrade and redirects Playwright's could send Playwright elsewhere; whoever runs it already runs code on the machine.
- Not in the ticket: the Playwright-version line names `attach` too; the deadline line is also printed when the deadline passes during the HTTP request; an endpoint with a trailing slash is refused, like any path.
- Measured by me on macOS with Playwright 1.65.1 and the Electron 45.4.1 reference fixture started hidden (scripts outside the repository, `/tmp/t457-lab/`): Playwright's own `attach` before the window exists exits 1 with `Target.createTarget: Not supported` and leaves a session; the page target arrives as an event 4 s later when the window is held back 4 s; after one screenshot a trace has 0 frames and the video 1530 bytes, with focus emulation 8 or 9 frames and 62 to 74 KB in 5 of 5 runs, after `detach()` 0 frames again. The new command ran against that Electron app: attach while the window was 3 s away, snapshot, screenshot, a trace with frames, a video, close with the app still running, and the refusals.
- No proof runs Electron: P1 drives Playwright's headless Chromium, which needs no Electron install. The Electron reference skill (#377) is the first committed run against Electron. Playwright's own Chromium does not fail without a window (it opens `about:blank`), so in P1 the no-window case is refused by Aletha's wait alone.
- The performance half of the V-2 row (DevTools performance profiles) is not built; `trace` is Playwright's trace. #12 stays open for it.
- Focus emulation covers the one page Playwright attaches to; a second window was not measured. The line for an unreadable `media-state.json` still names only `open`.
- The driver file `.agents/skills/verify-aletha/drivers/drive-web.mjs` is 560 lines (408 before). The ratchet judges `packages/` and `tools/` only, and `drivers/` takes one file per feature, so it was not split.
- Not ticketed: none of the points above is a defect I reproduced that remains, or blocks an MVP requirement.

## Untested until merge

- Linux: P1's attach part (headless shell with `--remote-debugging-port=0`, the `DevToolsActivePort` file) and the unit tests' fake endpoint ran on macOS only. One test attaches through `http://localhost:` and needs `localhost` to resolve to a loopback address on the runner.
- Electron on Linux (it needs a display there); nothing in this PR starts Electron.
- `gate-exec` re-running the proofs: no Actions job starts before 2026-12-01.
