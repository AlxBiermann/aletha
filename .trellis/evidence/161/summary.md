## Summary

The repo now has its first reference app for V-1 and the web driver: a tiny Vite/React app titled
"Trellis reference app" in `fixtures/reference/vite-react/`, with its own package manifest and
lockfile, outside the root workspace. A new CI workflow `fixtures` installs it from its lockfile,
builds it, starts it and checks the page on a clean runner, once per folder under
`fixtures/reference/`, so the Next.js and Electron fixtures only add a folder. The shared shape of
all three fixtures is written down in `docs/architecture.md`, "Reference fixtures".

## Changes

- New reference app: counter button, todo list with an empty-input message, dark-mode checkbox
  kept in `localStorage`, and a `reference app ready` console message; no network, clock or
  randomness. Four dependencies at exact versions: `vite` 8.3.8, `@vitejs/plugin-react` 6.3.0,
  `react` and `react-dom` 19.3.1 (19 packages installed on Linux, 20 on macOS with `fsevents`;
  none has an install script).
- `pnpm --dir fixtures/reference/vite-react run smoke` builds the app, starts `vite preview` on a
  free local port, checks the page title, stops the server and ends with `smoke ok: vite-react`.
  Without the fixture's install it fails at once and names the install command.
- New workflow `fixtures` (job `fixtures`, one run per fixture folder): runs on pull requests and
  pushes to `main` that touch `fixtures/reference/` or the workflow, weekly, and by hand; read-only
  permissions, no secrets, no cache, actions pinned like `gate.yml`, 10-minute limit. It is not a
  required check. Its run on this pull request was green on Ubuntu 26.04 in 25 seconds (the
  `fixtures (vite-react)` job 13 seconds: install 2.6 s, smoke 2 s):
  https://github.com/AlxBiermann/trellis/actions/runs/45050698563
- `trellis drive web` was driven against the built app locally (new driver and feature map
  `reference-vite-react` in the `verify-trellis` skill): open, counter click, empty and real todo,
  dark-mode checkbox, console message, close.
- `AGENTS.md` names the new rule "Reference fixtures build and start on a clean runner" with its
  enforcer `ci:fixtures`.

## After merge

none

## Risks and deviations

- The fixture's `package.json`, `pnpm-workspace.yaml` and `pnpm-lock.yaml` are agent paths until
  #216 merges: until then an agent can change the fixture's dependencies in a pull request that
  merges by itself, and `ci:audit` checks only the root lockfile.
- The `fixtures` job runs pull-request code (the fixture's packages and `smoke.mjs`). It holds
  nothing worth stealing: no secret, no cache, read-only contents, and the token is not kept in the
  checkout.
- The `fixtures` job is advisory: its path filter means it never reports on pull requests that do
  not touch a fixture, so requiring it would block them.
- The browser drive of the app is not re-run in CI: the job that re-runs proofs has no network to
  install the fixture. It ran locally; the `fixtures` job covers install, build and start.
- Dark mode surviving a reload is in the app but not driven: `trellis drive web` has no reload
  command yet (#219).
- The offline lockfile proofs pass `--config.trust-lockfile=true`: without it pnpm 11 re-checks
  every lockfile entry against registry data, which needs the network. The real install in the
  `fixtures` job does that check.
- The workflow's `sudo sysctl` and `xvfb-run` steps are for the Electron fixture to come; the
  Vite app does not need them.

## Untested until merge

- The weekly `schedule` trigger and the run on a push to `main`: both run only from `main`.
