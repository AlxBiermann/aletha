# Python web apps

Read this when the repository's root holds a `pyproject.toml`, before you run its install. It
holds only what differs for a Python server; `web.md` holds how its page is driven. The
measurements below were taken with uv 0.13.7, Python 3.13 and uvicorn 0.58 on a FastAPI app.

## Install

A `uv.lock` beside `pyproject.toml` means uv manages the environment, in `.venv/` at the root
(the run's minimal environment drops `UV_PROJECT_ENVIRONMENT`, so a launch finds it there). The
install is the command the repository names (its README, CI or a smoke script), with every flag
it uses, such as `--no-install-workspace` or `--no-build`; without one, `uv sync --frozen`.
`--frozen` installs what `uv.lock` says and never rewrites it. Write that one command, flags
included, in each place the skill names the install.

Without `uv.lock` another tool manages the environment (Poetry, PDM, pip with a requirements
file), and `uv sync --frozen` fails there with `Unable to find lockfile`. Take that tool's own
install and its own read-only check of the environment for the uv commands below; `Launch` and
`Features` hold as written.

A server that serves its templates and static files from the checkout has no build: `doctor`
then checks the environment and nothing else, and `Launch` says that a change is live at the
next launch.

## Doctor

Check, in this order, each with `ctx.fail` naming the fix:

1. `uv` is on the run's `PATH`: look for it in each folder of `process.env.PATH` with
   `existsSync`. `ctx.run` of a command that is not there fails the run with
   `spawn uv ENOENT` and no fix.
2. The environment holds what `launch` runs: `.venv/bin/python` and the server's own entry
   point, such as `.venv/bin/uvicorn`. Fix: the install.
3. The environment matches the lockfile: the install with `--check` added changes nothing and
   exits 0 when the environment is complete; measured with one package's `dist-info` removed, it
   printed `The environment is outdated` and exited 1. Fix: the install. `ctx.run` fails the
   run on any exit but the one it expects, without your fix, so run the check through a shell
   that prints its exit code and read that line:

   ```js
   const INSTALL = ["uv", "sync", "--frozen"]; // the repository's install, as an array
   const check = [...INSTALL, "--check"];
   const { out } = await ctx.run("sh", ["-c", '"$@"; echo "exit: $?"', "sh", ...check], {
     label: "the environment matches uv.lock",
     includes: ["exit: "],
   });
   if (!out.includes("exit: 0")) ctx.fail(`the environment is outdated; run ${INSTALL.join(" ")}`);
   ```

Do not compare modification times of `.venv` with `uv.lock`: a sync with nothing to install
touches no file of `.venv` (measured after `touch uv.lock`), so the fix would not clear the
finding.

## Launch

Start the environment's interpreter, `.venv/bin/python -m <server> …` with `ctx.start`, or
`uv run --no-sync …`. A plain `uv run` syncs the environment before it starts the command
(measured: it reinstalled a package whose `dist-info` had been removed), so a launch would
change the install `doctor` has just checked and hide what it should report. Pass `-B` (or
`PYTHONDONTWRITEBYTECODE=1` in `env`) where the repository's own start does, so a run writes no
`__pycache__` into the checkout.

For uvicorn: `--host 127.0.0.1 --port 0 --workers 1`, no `--reload`. One process is all a drive
needs; the reloader and more workers start further processes, and the reloader restarts the
server when a file of the checkout changes. With `--port 0` uvicorn prints the port it got, on
standard error, after `Application startup complete.`:
`Uvicorn running on http://127.0.0.1:<port> (Press CTRL+C to quit)`, so
`ready: /Uvicorn running on (http:\/\/127\.0\.0\.1:[1-9]\d*)/` gives the URL without a trailing
slash; `[1-9]` makes a server that prints the `0` it was given fail the start instead of
returning a URL without a port. Other servers (gunicorn, hypercorn, `flask run`, `manage.py runserver`) print their own
line: read it from the start block of the first drive. The runner stops the process group
`ctx.start` began, the interpreter and every child it started.

## Features

A route the server answers by itself, without the page (a health check, a JSON endpoint the
page or another client calls), is a feature of this surface: a monitor or a client depends on
it as a user depends on the page. Give it a map and a driver beside the page's features, and
cover the module that declares the route.

Drive it in the browser: `open` the route's URL (`app.url` plus its path), then `snapshot`.
Chromium shows a JSON response as one line of text, quoted, with its quotes escaped; measured
for `{"ok":true}`:

```text
- generic [active] [ref=e1]: "{\"ok\":true}"
```

Assert that whole line, so that any other answer fails it: measured with the route removed,
FastAPI answered `404` with `{"detail":"Not Found"}`, which the browser shows the same way. The
status code and the content type are not in the snapshot; say so in the map's `Gotchas`.
