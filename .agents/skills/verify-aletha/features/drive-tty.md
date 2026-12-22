---
covers:
  - "packages/cli/src/verify/tty*"
  - "packages/cli/src/verify/drive-options.ts"
  - "packages/cli/src/verify/drive-state.ts"
  - "packages/core/src/tty-*"
  - "packages/core/src/drive-state.ts"
  - "fixtures/drive/tty/**"
last_verified: 2026-12-22
status: verified
---

# drive-tty

## Sub-features

- `aletha drive tty start [--cols 80] [--rows 24] -- <command…>` runs a command in a terminal of its own
  and prints `started: <command> (session <s>, 80x24)`. A session of that name that is still open is
  closed first. The environment is that of a verify run (no token) with `TERM=xterm-256color`.
- `send <text>` types text, `press <key>` a key: `Enter`, `Tab`, `Escape`, `Space`, the arrows, `Home`,
  `End`, `PageUp`, `PageDown`, `F1` to `F12`, `Ctrl-A` to `Ctrl-Z` or one character. Arrows follow the mode
  the program asked for. Both print `ok: …` and are refused once the command has ended.
- `wait <regex> [--timeout <seconds>]` returns as soon as the visible screen matches, on output and never
  after a fixed time. After its time (1 to 600 seconds, default 30), or when the command ends without a
  match, it prints the screen, then one line, exit 1.
- `screen` prints each visible row behind `| `, without blanks at its end and without empty rows at the
  bottom, then `cursor: row 1, column 7 of 80x24`, with `, full-screen view` on the alternate screen and
  `ended: with exit 3` after the end. `--expect <regex>` judges it; `^` and `$` stand for a row's ends.
- `resize <cols> <rows>` changes the size; the program gets its `SIGWINCH`.
- `exit-code [--expect <n>] [--timeout <seconds>]` waits for the end and prints `exit: <n>`. The last
  screen and the exit code can be read until `close` or the next `start`.
- `close` ends every process of the terminal: `SIGHUP`, as a closed window sends, then `SIGKILL` after two
  seconds. It also ends what a finished command left in the background, and the command of a session whose
  holder was killed. A session nobody calls for 15 minutes closes itself.
- One line and exit 1 for a session that is not open, an unknown key, a bad pattern or size, and a missing
  `@xterm/headless` or `script`, each with its install.

## How to get to it (user POV)

`aletha drive tty start -- npm run setup`, `aletha drive tty wait 'Project name'`,
`aletha drive tty send demo`, `aletha drive tty press Enter`, `aletha drive tty screen`,
`aletha drive tty close`. `--session` and `--out` work as in `drive web`; the options of `start` go before
`--`. The project needs `@xterm/headless` (`pnpm add -D @xterm/headless@6.0.0`).

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs drive-tty`. On a shell prompt it asserts the
screen with its cursor, the typed answer, exit code 3, a screen that does not match and input refused after
the end. On `fixtures/drive/tty/screen.mjs`, a full-screen program, it asserts the arrow key in application
mode, the size after `resize`, the screen of the full-screen view, a `wait` that never matches and exit
code 4 after `q`. Last it closes a command that ignores `SIGHUP` and checks with `ps` that neither it nor
the session's holder is left.

## Gotchas

- The terminal is the system's `script`, no Node module: `docs/architecture/drive.md`, "Terminal", has the
  choice and what macOS and Linux do differently.
- A `wait` on a text that was on the screen before the key returns at once: wait for what the key changes.
- A process that starts a session of its own (a daemon) leaves the terminal, and `close` does not reach it.
  Nor does it reach a job an interactive shell put into a group of its own, once that shell has ended.
- Driven on macOS 27 and, in the image `node:24-bookworm`, on Linux on 2026-12-22.
- `packages/core/src/drive-state.ts` holds the session state of every driver, `drive mobile` included: a
  change for one drifts this map too.
