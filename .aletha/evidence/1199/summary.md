## Summary

Eight fixes to our own CI and ticket tooling. A red test run now shows the failing test, not a passing test's long report. `ship` prints your merge command when a PR waits for you, and waits when `main` already holds the PR's exact files. Editing a PR's title or text no longer restarts CI. Text quoted in a PR can no longer switch off CI on `main`, as happened with #1247. An isolated agent session reaches only GitHub, the npm registry and its model provider. The `fixtures` workflow drives the generated verify skills in a browser, all but Electron's.

## Changes

- #1181: the gate's `test` check prints the console output of failing tests only; which tests run and what counts as red stay the same.
- #1119: when `main` holds the exact tree of a PR that GitHub still shows as open, `ship` only waits; after 15 minutes it stops, leaves auto-merge on and sends the operator to GitHub first.
- #605: under `awaiting human merge`, `ship` prints `  run: gh pr review … && gh pr merge …` (or the `--admin` form for a PR your own account opened); the PR text names the same command.
- #96: an edit of a PR's title or text starts no CI job and cancels none; a changed base branch still runs everything.
- #96: a red `main` files its `main-red` issue even when somebody set that label by hand on another issue.
- #1251: GitHub's skip instructions are written with a hyphen in every PR title and text, by `ship` and by the product's `aletha task pr`; `ship` refuses to push when the newest commit message holds one.
- #354, #1248: the image of the isolated session builds again; `agent-session.mjs --container` runs the session on a closed Docker network; the only way out is a small proxy with a fixed list of hosts. `doctor` prints whether the network is restricted.
- #375: after its smoke, each `fixtures` job checks the committed verify skill and drives every verified feature; what it does not drive it names.

## After merge

none

## Risks and deviations

- #1251 and #1248 joined the batch during the run, on the orchestrator's order, with the proof criteria P15 and P16.
- The image's `gh` moves from 2.105.0 to 2.108.0 and now comes from its GitHub release with a checksum, because GitHub's package source keeps only the newest version. A real build of that part gave `gh version 2.108.0` at `/usr/bin/gh` on arm64 and amd64, and a wrong checksum stopped it.
- The real container session was checked with an image built with `gh` 2.108.0: `curl`, `git`, `gh`, `pnpm`, Node and Bun reached GitHub and the npm registry; `example.com`, `1.1.1.1`, `host.docker.internal` and plain HTTP were refused, with and without the proxy. The doctor said `egress: restricted`, and no network or proxy was left behind. No model provider was called: no key was used.
- Isolated sessions can no longer download anything outside the list, such as the Playwright browser or packages from other registries, and `--container` refuses a Docker Engine before 28, which would not keep the host's own services out of reach.
- `ship` now also waits, instead of refusing, when GitHub shows a conflict on a PR whose exact tree `main` already holds.
- The issue text of #96 left the job names unquoted; that is invalid YAML, so they are quoted here.
- The Electron skill is checked but not driven: on Linux a screenshot of its hidden window times out (reproduced in a container). #1250 holds the finding.
- The `fixtures` job drives Go, Rust, PHP, Python and Spring too, not only the JavaScript fixtures; that costs extra runner minutes, which GitHub does not bill for a public repository.
- `audit (solid)` is red on `main` already (#1243), so it is red here too. It is not a required check.

## Untested until merge

- A PR that GitHub really merged without recording it: only the offline test with real git histories plays it.
- `main-red` with the new filter files an issue only on a red `main`; the test runs both workflow scripts with a fake `gh`.
- The `fixtures` drives on a GitHub runner, and CI after `ship`'s own edit of this text (#96): both run on this PR. The orchestrator checks them before approving; the results are in a comment on the PR. Angular, Vue and Solid have not been driven outside macOS before, PHP only in part.
