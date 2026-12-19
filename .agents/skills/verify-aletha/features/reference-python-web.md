---
covers:
  - "fixtures/reference/python-web/**"
last_verified: 2026-12-19
status: verified
---

# reference-python-web

## Sub-features

- FastAPI serves the same `Aletha reference app` as the JavaScript fixtures, with a counter,
  todos, the empty-input alert and a `Dark mode` setting in `localStorage`.
- `GET /api/health` answers `200`, `application/json`, `{"ok":true}` before the static mount.
- The uv project has no JavaScript manifest or Aletha files. Its own `mypy.ini`, `.importlinter`
  and development dependencies activate type, import and size checks after `aletha init`.

## How to get to it (user POV)

In `fixtures/reference/python-web`, run `uv sync --frozen --no-install-workspace --no-build`,
then `uv run --no-sync uvicorn reference_app.web:app --host 127.0.0.1`. Open
`http://127.0.0.1:8000/`, click `Count: 0`, submit `New todo` with Enter or `Add`, check
`Dark mode` and reload. Only the theme persists. `curl http://127.0.0.1:8000/api/health`
reads the FastAPI route. Stop with Ctrl+C. `node smoke.mjs` runs its own server, checks both
responses without a browser and ends with `smoke ok: python-web`.

## Driving it with the CLI harness

After that install and `pnpm exec playwright install --only-shell --no-remove chromium`, run
`node .agents/skills/verify-aletha/scripts/drive.mjs reference-python-web` from the repo root.
The driver's doctor checks `uv --version` and the installed executables before starting anything.
The smoke reads the address from Uvicorn's ready line on `127.0.0.1`, port 0. After the HTTP
checks, `aletha drive web` opens the page in its own session. The driver checks the heading,
controls and `reference app ready` console message without errors or warnings; one click raises
`Count: 0` to `Count: 1`; an empty Add shows `Enter a todo first` without adding an item;
Enter adds `Buy milk` and clears the alert; Add appends `Walk dog`. The page turns from white to
charcoal, and the checked box and background survive `reload`, unlike the counter and todos.
The driver closes the session, checks the browser list and waits for Uvicorn to exit.

In a fresh git copy without the virtual environment, the driver runs this checkout's `init`,
runs the printed baseline command and commits the clean baseline as the base ref. The generated
`pytest`, `ratchet`, `mypy` and `import-linter` rows pass. In turn it writes a five-argument
function, a bad assignment, an import of `reference_app.web` and an import of `fastapi` in
`reference_app.domain`. Each must turn the corresponding row red with the specific diagnostic.

## Gotchas

- Run the install and drive in a scratch copy or set `UV_PROJECT_ENVIRONMENT` to an absolute
  path outside this checkout for both. The driver uses that environment (default `.venv` under
  the fixture) without copying it. The generated rules step may fetch pinned ast-grep on first use.
- Locked Ruff 0.17.8 reports `PLR0913` in text and `ruff/too-many-parameters` in the ratchet.
  The driver checks both on the same probe.
- `drive.mjs doctor` checks the driver contract without needing Python. Only the full local
  drive needs the install. Clean proof replay checks `init` and refusal without an install,
  not the browser or the Python tools.
