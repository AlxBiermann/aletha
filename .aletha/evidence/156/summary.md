## Summary

Proofs can now drive a real headless browser, which the coming web driver (`trellis drive web`)
needs. The repo pins Playwright at exactly 1.65.1, and the required CI job `gate-exec` downloads
Playwright's Chrome Headless Shell (plus FFmpeg for video) on pull requests before it re-runs the
proofs. On your machine or an agent's, the browser comes from one command, run once; a proof that
needs it and does not find it says so in one line that names that command. The PR also records the
correction for #188.

## Changes

- `playwright` 1.65.1 is a root dev dependency, exact version (no range). The lockfile gains only
  `playwright` and `playwright-core`; neither runs an install script, so CI's
  `pnpm install --ignore-scripts` installs them completely and downloads no browser.
- `gate-exec` gets one step on pull requests, after the unit tests and before the proofs re-run:
  `pnpm exec playwright install --with-deps --only-shell chromium`. It downloads Chrome Headless
  Shell 159.0.8154.6 (Playwright build `chromium-headless-shell` v1255) from
  `https://cdn.playwright.dev/builds/cft/159.0.8154.6/linux64/chrome-headless-shell-linux64.zip`
  and FFmpeg (Playwright build v1013) from `https://cdn.playwright.dev/dbazure/download/playwright/builds/ffmpeg/1013/ffmpeg-linux.zip`
  (FFmpeg has two fallback mirrors, the browser none), and installs the browser's Ubuntu libraries
  with `apt-get`. Which build it fetches is fixed inside the Playwright package, and the lockfile
  pins that package version, so the browser changes only with a Playwright upgrade. Nothing is
  cached.
- The judging job `gate`, the token permissions and the set of actions stay as they are; the new
  step uses no action and no token.
- Because the unit tests run before the browser is installed, a unit test that launches
  Playwright's browser fails in `gate-exec`: only proofs may use one, so `pnpm gate` keeps working
  without a browser.
- A probe, `fixtures/playwright/probe.mjs`, proves the setup: no install scripts (and it rejects a
  package that has them), the headless browser starts without loading anything from the network,
  and video recording writes a WebM file.
- `AGENTS.md` lists the one-time browser command; `docs/architecture.md` describes the CI step,
  why it is uncached, and that only proofs launch a browser, so `pnpm gate` runs without one.
- `.gitignore` ignores `.playwright-cli/`, where `playwright cli` writes snapshots when run by hand.
- `.trellis/corrections.jsonl` records the #188 mistake (class `untested-live-path`): `ship`
  armed auto-merge with a flag that had only been run against stubs.

## After merge

- On every machine that runs browser proofs (yours and any agent machine), once, from the repo
  root:

      pnpm exec playwright install --only-shell --no-remove chromium

  It downloads into Playwright's shared cache outside the repo (on macOS
  `~/Library/Caches/ms-playwright`); `--no-remove` keeps browser builds that other Playwright
  installations on the machine use.

## Risks and deviations

- Two proof criteria were tightened before work started: P5 now also requires the one-line setup
  message instead of Playwright's stack trace, and P7 is new (no line of the judging job `gate`
  mentions Playwright).
- After the review, the criteria changed again: P8 is new (the install-script check rejects a
  package that has such scripts) and P7 recognises job names with digits and underscores too.
- The ticket first placed the browser step before the unit tests; after the review it runs after
  them (ticket text updated), so a unit test that needs Playwright's browser fails in CI rather
  than passing there and failing everywhere else.
- The browser download is identified by version and build number, not by a checksum kept in this
  repo; the Ubuntu libraries come from the runner's apt mirrors at their current versions.
- Time: on this PR's run 45003544010, the browser step took 25 s (about 21 s for apt: package
  lists and nine font packages; 3 s for the headless shell; under 1 s for FFmpeg) and the proof re-run 16 s, so
  all of `gate-exec` took 2 min 47 s against its 10-minute limit, well clear of it; recent pull
  requests took between 2 and 6 minutes without the step (5 min 37 s on run 45000965227). So the
  time limit stays at 10 minutes. Nothing is cached, so every pull request pays the 25 s again.
- This PR's first run (45002976890) failed before its first step: the runner gave up downloading
  the pinned `pnpm/action-setup` from GitHub after three 100-second timeouts, an outage unrelated
  to this change. The agent identity cannot re-run jobs, so a new push started a fresh run.
- `pnpm audit --audit-level high` reports "No known vulnerabilities found", locally and in this
  PR's `audit` job (advisory, passed).
- Chrome Headless Shell v1255 and FFmpeg v1013 were already in Playwright's cache on the machine
  that captured the proofs, so nothing was downloaded locally.

## Untested until merge

- Runs on `main` after the merge skip the browser step (they re-run no proofs), so the first run
  that needs it after merge is the next pull request's `gate-exec`.
