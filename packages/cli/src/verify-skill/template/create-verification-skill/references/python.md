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
file), and `uv sync --frozen` fails there with `Unable to find lockfile`. Follow
`Another tool than uv` below in place of the uv commands of `Doctor` and `Launch`; `Features`
holds as written.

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

With uv, start the environment's interpreter, `.venv/bin/python -m <server> …` with `ctx.start`, or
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

## Another tool than uv

Launch the interpreter of the environment that tool made, wherever the tool put it, with the
server arguments above. Never assume `.venv/`: Poetry keeps its environments outside the project
unless it is configured otherwise, and the path holds a hash of the project's folder, so ask the
tool on each run and write no path into the skill.

Measured with Poetry 2.5.3 on a FastAPI app without `.venv/`, through the runner:

- `poetry env info --executable` prints the interpreter
  (`<Poetry's cache>/virtualenvs/<name>-<hash>-py3.14/bin/python`) and exits 0. Without an
  environment it exits 1 and creates none.
- `poetry check --lock` exits 0 when `poetry.lock` matches `pyproject.toml`.
- `poetry sync --dry-run --no-interaction` exits 0 whether or not a package is missing. Read its
  line `Package operations: 0 installs, 0 updates, 0 removals`; with one package's `dist-info`
  removed it began `Package operations: 1 install`. Run it only after `poetry env info`: without
  an environment it creates one, and `doctor` must not.

```js
/** The interpreter of the environment Poetry keeps for this folder, or null without one. */
async function interpreter(ctx) {
  const command = ["poetry", "env", "info", "--executable"];
  const { out } = await ctx.run("sh", ["-c", '"$@"; echo "exit: $?"', "sh", ...command], {
    label: "find Poetry's environment",
    includes: ["exit: "],
  });
  return out.includes("exit: 0") ? out.trim().split("\n")[0] : null;
}
```

`doctor` calls it after it found `poetry` on the `PATH` and names the repository's Poetry install
when it is null; `launch` passes it to `ctx.start` as the command. For PDM, pip or another tool,
find the same three things in its own help and try each once: a read-only command that prints the
interpreter, a read-only check against the lock or requirements file, and the install as the fix.
Where the repository creates the environment itself (`python -m venv <folder>`), its interpreter is
`<folder>/bin/python`.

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
