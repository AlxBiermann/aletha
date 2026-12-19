## Summary

Check `python-web` alongside the six JavaScript reference apps in the [fixtures workflow for this branch](https://github.com/AlxBiermann/aletha/actions/workflows/fixtures.yml?query=branch%3Aagent%2F819-fixtures-workflow-the-python-web-fixture). The Python jobs use the app's own `pyproject.toml` and `uv.lock`, without a pnpm wrapper. The workflow stays advisory and read-only, with weekly smokes and daily audits.

## Changes

- Discovery pairs each fixture with pnpm or uv. It rejects invalid folder names, mixed or incomplete project files, symlinks and submodules before creating either matrix.
- `fixtures (python-web)` runs `uv lock --check --no-build`, `uv sync --frozen --no-install-workspace --no-build` and `node smoke.mjs`. It requires exit 0 and the final line `smoke ok: python-web`.
- `audit (python-web)` runs `uv audit --locked --no-build` including development dependencies. Findings and service failures both fail the job.
- Both jobs set up uv outside the checkout, disable caching and use fresh environment paths under the runner's temp directory. JavaScript still uses pnpm, with its existing high-severity audit threshold.

## After merge

none

## Risks and deviations

`uv audit` is experimental in uv 0.13.7. Locally, the workflow scripts discovered six pnpm fixtures and one uv fixture, installed 33 packages with Python 3.13.13, served `/` and `/api/health` with HTTP 200 and reported no vulnerabilities or adverse statuses in 34 audited packages. The `reference-python-web` Chromium drive and all 38 workflow tests passed. Negative checks rejected stale locks, a missing wheel, a failed advisory request, a smoke with a wrong last line and a nonzero smoke with the right last line.

P3 now uses `with-copy.mjs --git` and checks the unpinned uv diagnostic. The original copy lacked Git metadata, so `git ls-files` would have failed before checking any action. P5 covers the review finding that sparse checkout can hide a fixture missing both Python project files. A new stack must add discovery and installation support with its fixture or discovery will fail. Scope clarifies that the native fixture section also describes the two CI jobs.

## Untested until merge

The first scheduled runs on `main`. The weekly and audit-only schedules were exercised in the workflow simulator.
