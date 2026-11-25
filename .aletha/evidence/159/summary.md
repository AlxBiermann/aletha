## Summary

The ticket asked for one command to drive a web page in a real browser, the first piece of V-2.
`trellis drive web open|click|type|fill|press|snapshot|screenshot|console|close` now runs Playwright
CLI (from the `playwright` 1.65.1 dev dependency already in the repo) in a headless Chromium with
an in-memory profile, so an agent can open a local page, act on it, read the page and its console,
and save screenshots into the git-ignored `.trellis/.cache/drive/<session>/`. The known failures
(a missing target, a closed session, a missing browser or Playwright) end with exactly one line
that names the cause and the command that fixes it; other Playwright errors print Playwright's own
error line, never a stack trace.

## Changes

- New `trellis drive web <action>` with `--session` (default `trellis`) and `--out`; `open` also
  takes `--allow-origin`, `screenshot` takes `--name`. Only http and https URLs open.
- The browser is Playwright's own headless Chromium (never the machine's Google Chrome), with a
  fresh in-memory profile, network limited to the page's origin, and none of the
  `PLAYWRIGHT_MCP_*` or `PLAYWRIGHT_CLI_SESSION` variables or the user's global Playwright config
  that could point it at another browser or profile.
- Sessions live in Playwright's daemon between calls (state in Playwright's cache folder, not in
  the repo); `open` on a session left open closes it first and says so, a failed `open` leaves no
  browser behind, and an abandoned session ends by itself after 15 minutes without a command.
- A missing target, a closed session, a missing browser or a missing Playwright each exit 1 with
  one `drive web:` line naming the fix, never a stack trace.
- Screenshots print `artifact: screenshot <path>` with the path relative to the repo, ready for
  V-5 to register.
- The `verify-trellis` skill gets the `drive-web` driver, its feature map and a fixture page; the
  driver serves the page locally on a random port and drives every action and failure against a
  real browser.

## After merge

none

## Risks and deviations

- Dependencies: none added. `packages/cli` does not import `playwright`; it runs the executable
  `node_modules/.bin/playwright` as a child process. `.dependency-cruiser.cjs` would not stop such
  an import (it restricts only `core`), but `pnpm promote` refuses a bundle that loads anything
  but Node builtins, and this module uses only builtins and `commander`, so a later promote bundles
  it unchanged; the vendored `tools/vendor/trellis.mjs` is not re-promoted here.
- `open` sets `PWTEST_CLI_GLOBAL_CONFIG` to the session's output folder so Playwright does not merge
  `~/.playwright/cli.config.json`. The variable is a Playwright test hook, not public API; it works
  in the pinned 1.65.1 and needs a check when Playwright is upgraded.
- A failed action (for example a missing target) keeps the session open on purpose so the caller
  can retry; the driver and the docs end every drive with `close`.
- Unit tests use a fake Playwright executable and never start a browser; real-browser behaviour
  rests on the driver and the proofs, which CI runs after it installs Chromium.

## Untested until merge

- none
