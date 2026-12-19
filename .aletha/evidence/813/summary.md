## Summary

Use `fixtures/reference/python-web` to try Aletha on a FastAPI app with a working Python gate. It runs the same counter, todos and dark mode as the JavaScript fixtures, adds `GET /api/health`, and uses uv without triggering JavaScript detection. The [installed run](https://github.com/AlxBiermann/aletha/issues/813#issuecomment-7864953036) and [repeat after merging main](https://github.com/AlxBiermann/aletha/issues/813#issuecomment-7865636515) record the real Chromium session, clean baseline and rejected changes.

## Changes

- Run `uv sync --frozen --no-install-workspace --no-build` and `node smoke.mjs` in the fixture. The smoke checks HTML and JSON on Uvicorn's assigned loopback port and stops the server.
- Run `node .agents/skills/verify-aletha/scripts/drive.mjs reference-python-web` from the copy root. It checks empty input, both ways to add a todo, the counter, console, theme after reload, health and cleanup.
- The driver runs this checkout's `init` and baseline command in a scratch repo. The generated pytest, ratchet, mypy and import-linter rows pass. Separate probes fail on five parameters, a bad type, and imports of the web layer and FastAPI from the domain.
- The owner now reviews reference `pyproject.toml` and `uv.lock` files. Other Python app files stay on agent paths. The shared policy mirror and manifest, lock and source cases joined Scope to keep the existing policy equality assertion intact. All 262 targeted ownership tests passed.
- The architecture now specifies native manifest discovery, direct Node smoke and toolchain-specific audits for non-JavaScript stacks.

## After merge

none

## Risks and deviations

Clean `gate-exec` has no Python install or network to get one. P7 now runs the real `init` without uv and checks the generated Python rows and absence of ESLint. P9 checks that the driver refuses missing uv and dependencies. P5 now unsets `UV_PROJECT_ENVIRONMENT` so an external install cannot mask a missing one. These checks do not replace the mandatory installed drive linked above. Locked Ruff 0.17.8 names `PLR0913` as `ruff/too-many-parameters` in SARIF; the driver checks both forms on the same input. Import Linter 2.18 warns that the generated `--config` option is deprecated but still enforces the contract.

## Untested until merge

The clean Linux install, smoke and native audit in the `fixtures` workflow belong to #819. This PR leaves CI unchanged: its pnpm-only discovery does not see the Python fixture. Locally `uv audit --locked` reported no known vulnerabilities or adverse statuses in 34 packages with uv 0.13.7; the audit command is experimental.
