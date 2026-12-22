---
name: create-verification-skill
description: Interview this repository and write its verification skill, the scripted way to launch the app, drive its features as a user would and record that they pass, checked and run by the aletha CLI. Use when the repository has no verify skill yet, when asked to create or regenerate a verification skill, or right after aletha verify install.
---

# Create a verification skill

A repository needs a scripted way to drive the real app and prove behaviour: launch it, use a
feature the way a user does, and show the resulting state. This skill writes that as a skill of
this repository, `.agents/skills/verify-<app>/`, in the shape the `aletha` CLI checks and runs.
You bring the judgment (what the app is, how it starts, what its features are); the CLI brings
the verdict: `aletha verify lint` checks the folder, `aletha verify doctor` and
`aletha verify drive` run it, and only a recorded passing run makes a feature count as verified.

You write for the next agent, not for a human: it reads the generated skill cold, in the middle of
a task, without ever having seen the app. `aletha` below is the Aletha CLI as this repository runs
it (through its package manager, or by path). The generated skill writes it as `aletha …`; when
the repository neither depends on the CLI nor has a script for it, the hand-over says how this
run reached it.

Work through the five steps in order. Each one ends with something you can check.

## Local mode

When `aletha local path` exits 0, the repository runs Aletha in local mode: its Aletha files,
skills included, live in the folder that command prints, outside the repository, and the team
does not see them. Then:

- The skill folder is the one `aletha verify new` prints in its `created:` line, under that
  folder, not `.agents/skills/verify-<app>/` of the repository; this generator lies next to it.
  Use that path wherever a step below names `.agents/skills/verify-<app>`. `aletha verify list`,
  `doctor` and `drive` find the skill there by themselves and still launch the app in the
  repository.
- Nothing is committed: skip step 4.6 and the `.gitignore` change the surface's reference asks for,
  and change no file of the repository for the skill.
- A map's `covers` globs are paths of the repository, as always.

## 1. Interview the repo, not the user

Answer these from the code, the scripts, the configuration and the docs. Ask the user only what
the repository cannot show (a credential, which of two apps matters), and ask everything at once.

- **Surface.** What does a user touch: a web UI, a desktop app, a terminal UI, a mobile app, an
  API? A repository can hold several; take the main one and note the others in the hand-over.
- **Stack and package manager.** Framework and version, language, and the package manager the
  lockfile names. Every command you write uses that package manager.
- **Install, build, start.** How the app is installed, built and started for verification. For a
  root with a `pyproject.toml`, read `references/python.md` before you run its install. Prefer
  the repository's own scripts (package scripts, a Makefile, the README's quickstart) over a
  command you compose. Prefer the built app over a development server when both exist: it is what
  users get, and it does not recompile in the middle of a drive.
- **Host and port.** Where the app listens, whether the port can be chosen (an option, an
  environment variable, port 0), and which line of its output says so.
- **Environment variables.** Every variable the app reads to start, with a value that is safe for
  verification. Note which of them are secrets.
- **Auth.** Whether a user signs in, and with which account a verification run can do so: a seeded
  user, a test mode, a login the app offers for development.
- **Seed data.** What a fresh instance contains, which migrations and seed commands produce it,
  and which features need data that is not there.
- **Ready.** What "ready" looks like: the app is usable, not merely a port that answers. A server
  can accept connections while its migrations still run. Find the output line that is printed
  when a user could start working.
- **Side by side.** Whether two instances can run at once (ports, data directories, lock files,
  browser profiles). If they cannot, the generated skill says so in `Launch`.
- **Features.** What a user can do, taken from routes, pages and components, menus, commands and
  the docs. Existing end-to-end tests are the best source of real flows and stable handles.

**Stop here if the checkout does not build or start as it is.** Run the install and the build the
interview found once, in the checkout. On a surface `aletha drive` drives, the start is tried
by the first drive (step 3), through the runner, which stops it again: never start the app
yourself in the background. A surface without a driver you start once in the foreground and stop
as its docs say. When the install or the build fails, or the start block of the first drive shows
the repository's own start command failing (an error, or an exit before the ready line; not
your `ready` pattern timing out, which is yours to fix in `launch`), report precisely what you
ran, what failed and what is missing, and remove `.agents/skills/verify-<app>/`: a skill written
against a broken base teaches wrong steps.

Then read the references in this skill's `references/` folder that fit what you found. The rule,
which holds whatever files the folder contains:

- `references/web.md` for every surface `aletha drive web` drives: a web UI, and a desktop app
  built on Chromium once a session is attached to it.
- `references/http.md` for an HTTP API, a surface without a page: its requests, and the database
  state they leave.
- `references/tty.md` when the product is a command: a command line or a terminal UI.
- `references/mobile.md` for an Android app on an emulator.
- `references/no-driver.md` for a surface none of these drives, such as an iOS app.
- `references/python.md` in addition, when the repository's root holds a `pyproject.toml`: how a
  Python environment is installed, checked by `doctor` and started, and why a route the server
  answers by itself is a feature too.
- `references/<framework>.md` in addition, when the folder holds one for the framework the
  interview found. The file is named after the framework in lower case; list the folder to see
  which exist. It holds only what differs for that framework; without one, the files above are all
  there is. How a session is attached to a desktop app is written only in its framework's
  reference: while the folder holds none for it, that app is a surface without a driver.

## 2. Generate the skill

Run `aletha verify new <app>`. `<app>` is the name its users know the app by (the title of its
page or window, the product's name in the docs), in kebab-case and without the name of the
organisation or of the framework; take the package's or the folder's name only when the app
shows none. The organisation's name is the maker's: the company, the project or the product
family whose other apps carry it too (an app titled "Aletha reference app" in Aletha's repository
is `reference-app`). The command writes the skeleton `.agents/skills/verify-<app>/` and refuses
when that folder exists: then a skill is there already, and you improve it instead of replacing
it. The skeleton is a draft on purpose: `aletha verify lint .agents/skills/verify-<app>` lists
every placeholder (`TODO`, `TBD`, a marker in angle brackets) and every missing file, and that
list is what is left to write. The lint does not look inside backticks or code blocks: leave a
marker there only where it stands for any value (`<feature>` in a command line), never where
this app has one. Replace each placeholder with what the interview found; leave none, and write
nothing you did not observe. `aletha verify doctor` and `aletha verify drive` refuse a skill
folder the lint still has a finding for (a placeholder, a missing file or section; a missing or
stale run record does not stop them), so `SKILL.md` is complete before the first drive: what
only a drive shows (what a run leaves behind, and where) you write from the surface's reference
now and correct in step 4.

**`SKILL.md`.** The frontmatter keeps `name: verify-<app>`, equal to the folder name. The
`description` names the app, its surface and when to reach for the skill, and contains `Use when`.
The body has exactly these six sections, in this order, none empty:

- `Launch`: what `launch` starts and with which command, where that command comes from, the
  environment it sets, how long a first start takes, what the ready line is, where the data lives
  and whether a second instance may run beside it.
- `Doctor`: the command `aletha verify doctor`, what it checks in this repository, and the fix
  for each thing it can report.
- `Drive`: the command `aletha verify drive <feature>`, how the drivers reach the app (the
  handles they use and where those come from), and `aletha verify list` for the features.
- `Evidence`: what a run leaves behind and where, and how to capture a drive as a proof:
  `aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`, `P1` being the id of a
  proof criterion of the ticket whose change the drive proves, then `aletha evidence artifacts P1`,
  which registers the screenshots, videos and traces the drive's `drive web` calls wrote: the
  runner prints one `artifact:` line for each before its verdict, and each needs a fixed
  `--name` (an auto-numbered one is refused). Keep these commands where the
  repository has `.aletha/policy.json`; it runs only on a branch `<branchPrefix><N>-…` with
  `origin/main` fetched (measured: without the policy, the branch or `origin/main` it was refused
  with exit 1 and a line naming the missing one). Elsewhere a drive's proof is its transcript and
  its run record. State the standard a proof meets: the real user path, not an internal setter
  or a test-only endpoint; the action and the resulting state, not only the last screen; side
  effects (a row written, a file saved, a message sent) checked beside what is visible; a mock
  only where production already has a boundary to an outside system.
- `Cleanup`: that the runner stops what a run started; the command `aletha verify cleanup`, which
  stops the process groups, closes the browser session and removes the temp folders a killed run
  left, and nothing else;
  which state a launch creates and where; that neither of them removes evidence, and the command
  a person runs to remove it once nobody needs its files.
- `Helpers`: every helper the skill has, with its exact parameters, read from `app.mjs` and the
  drivers after their last edit. Helpers are functions in `app.mjs` or in a driver. A driver may
  import from `app.mjs` and from Node's built-in modules, never from another driver or another
  file: a run record binds only `app.mjs`, the driver and the map, so a change elsewhere would
  leave the record current. The skill has no `scripts/` folder and no manifest of its own.

**`app.mjs`.** It exports these two functions, which get the runner's `ctx`, and whatever helpers
the drivers import from it.

- `doctor(ctx)` answers "is this checkout worth driving?" and only reads: dependencies installed,
  the build there and not older than its inputs, required files and configuration in place. The
  inputs are what the build command reads (the source folders, the build tool's configuration,
  the package manifest and the lockfile), every file and folder below them compared by
  modification time, as `references/next.md` shows; the package manager's own settings belong to
  the check of the install. For each missing piece it calls
  `ctx.fail("<what is missing>; <the command that fixes it>")`. It installs nothing, builds
  nothing and starts nothing.
- `launch(ctx)` brings the app to a usable state and resolves to `{ url, stop }`, `url` null for an
  app without an address, such as a command. When the app keeps data or a browser profile, give it
  an empty directory from `await ctx.tempDir()`, which the runner removes after the run; an app
  that keeps none needs none. Run migrations and seed
  commands with `ctx.run`; start every server with `ctx.start(command, args, { cwd, env, ready, timeout })`.
  `cwd` is the app's root unless you set it, and must be a folder inside it. `ready` is a regular
  expression tried on each line of standard output and standard error, a trailing carriage
  return removed and its `g` and `y` flags dropped; the first line that matches resolves the
  call to `{ match, output, stop }`, `output` holding the lines up to and including it. The call
  fails the run when the process ends first or no line matches within `timeout` seconds (60
  unless you set it); the transcript's start block then shows the last 20 lines of its output,
  where you read the ready line to match.
  A whole run, launch included, has 300 seconds unless `aletha verify drive` gets
  `--timeout <seconds>`; an app that needs longer gets both numbers written into `Launch`.
  Return the `stop` that `ctx.start` gave you: the runner owns the process and stops it and its
  children however the run ends. Never spawn a server yourself, never start one in the
  background or as a daemon, never wait a fixed time, and never stop a process by name or by a
  port.

The run has a minimal environment: the path, the home directory, locale and `CI`, the proxy
variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`) and CA bundles of a sandbox, and no token.
Whatever else a server needs, `launch` passes in the `env` of `ctx.start`; `ctx.run` takes no
environment of its own, so a command run with it gets its values as arguments. A secret never
goes into the skill: `launch` reads it from a file the repository already keeps out of git, and
`doctor` names the file and the key when it is missing.

The shape of a complete `app.mjs`, for an app whose start script takes its port and data
directory from the environment and prints its address once it is up. The commands, variables and
paths are this example's; yours come from the interview.

```js
import { existsSync } from "node:fs";
import { join } from "node:path";

export function doctor(ctx) {
  if (!existsSync(join(ctx.root, "node_modules"))) {
    ctx.fail("dependencies are not installed; run npm ci");
  }
  if (!existsSync(join(ctx.root, "dist/server.js"))) {
    ctx.fail("the app is not built; run npm run build");
  }
}

export async function launch(ctx) {
  const data = await ctx.tempDir();
  await ctx.run("npm", ["run", "seed", "--", "--data", data], { label: "seed the data" });
  const server = await ctx.start("npm", ["run", "start"], {
    env: { DATA_DIR: data, PORT: "0" },
    ready: /^listening on (http:\/\/\S+)$/,
  });
  return { url: server.match[1], stop: server.stop };
}
```

The `--` of `npm run seed -- --data` is npm's; pnpm takes options without it and hands a `--` on
to the script (measured with pnpm 11.25 on `vite preview`: `pnpm run preview -- --port 0` ran
`vite preview -- --port 0`, which ignored the port; `npm run preview --port 0` ran
`vite preview 0`). `pnpm run` also installs first when it finds the install missing or outdated,
which wrote a `node_modules` into a checkout whose package has no dependency; `pnpm
--config.verify-deps-before-run=false run <script>` does not, and `doctor` names what is missing.

**`features/README.md`** is finished as the skeleton wrote it. It holds the format of a feature
map and how to add a feature. Never add a table or a line per feature: the folder is the list,
and `aletha verify list` prints it.

Nothing else is needed in the folder, and some names are refused in it wherever they appear:
`scripts/`, a package manifest or lockfile, agent instruction files, lint and compiler
configuration. Notes that help the next agent go into the six sections or into a feature's
`Gotchas`.

## 3. Seed the feature map

Pick the three to five features a user of this app could not do without, fewer when it has fewer.
Each one is two files with the same id (kebab-case): the map `features/<id>.md` and the driver
`drivers/<id>.mjs`.

**The map** describes the feature from the user's point of view; its format is in
`features/README.md`. Frontmatter: `covers` (globs of the source files that implement the
feature, so a change to them shows that the feature must be driven again; a file several
features share goes into the `covers` of each one whose promise a change to it can break (a
shared stylesheet into a dark-mode feature's), not into every map), `last_verified` (the format
needs a date: the day you write the map, which a recorded pass overwrites with its own day) and
`status: draft`. Body: `Sub-features` (one behaviour per bullet), `How to get to it (user POV)`,
`Driving it with aletha verify` (what the driver does and which end state it asserts) and
`Gotchas` (first what the interview showed a driver must know, such as a result that arrives
late; after a drive, what surprised you, and drive with `--record` again). Every bullet under
`Sub-features` is a promise the driver keeps: it asserts each one, or it fails where it cannot
and the feature stays a draft (below). A behaviour you choose not to drive is no sub-feature:
say it in `Gotchas`, or leave it out.

**The driver** is `export default async function drive(ctx, app)`; `app` is what `launch`
resolved to. It passes by returning and fails by a failed expectation, by `ctx.fail(message)` or
by throwing. `ctx.fail` does not return, in a driver as in `doctor` and `launch`: nothing after
it runs. A driver never prints a verdict and never catches a failed expectation: the runner
records every failure when it happens and decides alone. `ctx.aletha(args, expect)` runs the CLI and
`ctx.run(command, args, expect)` any other command, both in the app's root; `expect` is
`{ label, exit, includes, excludes }`, each call resolves to `{ code, out }`, and prints its command
and output into the run's transcript. The whole `ctx` works in a driver as in `doctor` and `launch`:
a journey over a restart is `await app.stop()`, then a second `ctx.start` on the same data.
`ctx.session` is the name of the run's driver session. The reference for the surface shows a
complete driver.

On a surface `aletha drive` drives, explore the app through the runner, never by starting it
yourself: once the lint is clean (step 2), give the first feature a driver that only opens the
page (or attaches) and takes a snapshot, sends one request, or starts the command and prints its
screen, and run `aletha verify drive <feature>` without `--record`. The transcript holds what the
call printed (the address shows as `<url>`), and the runner stops the app (measured on a Vite app:
no process of it was left). Grow the driver from there; a call a reference says to run by hand (a
`style`, a `metrics`) goes into it the same way.

What a good driver does:

- It drives the real user path: the clicks and keys a user needs, from the page a user starts on.
- It uses stable handles: roles and accessible names as `aletha drive web snapshot` prints them,
  labels, test ids, routes. Never coordinates, tab order, or a snapshot ref written into the file
  (refs change from run to run).
- It asserts the resulting state after each action that matters, and a side effect where the
  feature has one: with `ctx.run` against the data directory or the app's own interface, and
  what the page keeps in the browser's storage with `reload` (`references/web.md`).
- It asserts a state the action itself produced: if what you assert (an alert, an error text, a
  checked box) is already on screen before the action, first reach a state without it (a fresh
  page, or after an action that clears it), or the assertion proves nothing. The exception is a
  promise that a state survives the action, as a setting after a reload: there the state is on
  screen before the action by design, and the driver asserts it again after the action.
- A driver that asserts a state survived a reload first changes something the page keeps only
  in memory (a count) and asserts after the reload that it started over: otherwise only the
  CLI's `ok: reload` shows that the page loaded again. Where the page keeps nothing such, the
  map's `Gotchas` say that only `ok: reload` shows it.
- Where the map defines a state by several values (light and dark by background and text
  colour), every assertion of that state checks all of them.
- It needs nothing a previous drive left: every run starts from the launch's fresh state.

A journey the seed data cannot satisfy fails. Leave it failing, say in the map's `Gotchas` what is
missing and how to provide it, and never weaken the journey until it passes: a driver that
asserts less than the feature promises proves nothing.

The same holds for a journey the driver cannot finish, because the surface's reference has no
action for one of its steps, or because nothing a driver can read shows the result. The driver
goes as far as it can and then fails with `ctx.fail`, naming what it could not do; the feature
stays a draft, and its `Gotchas` say what is missing. Never cut a feature down to the part that
can be driven and record that part under the feature's name.

Before you leave a promise out because its check could never fail, break the promise once:
remove the behaviour in the checkout (and build again where the app has a build), drive the
check without `--record`, see whether it fails, and restore the behaviour and the build.
Measured: a setting kept off over a reload, left out of a Next.js map as unfailable, failed in 3
of 3 runs once the app stopped storing it. A check that fails stays in; one that still passes
needs a different assertion, not a smaller promise.

## 4. Prove it

Run the skill's own instructions once, in this order. Fix the skill where a step fails; when the
app itself is at fault, keep the failing feature as a draft and describe the fault in its
`Gotchas`.

1. `aletha verify lint .agents/skills/verify-<app>` until it prints `verify lint ok`. If the
   repository configures a formatter or a linter (a script, a commit hook, a CI step) and its
   installed dependencies can run it, run it over the skill folder now, over nothing else, and
   lint again: a run record holds the hashes of `app.mjs`, the driver and the map, and a
   formatter that rewrites one of them after the recording makes the record stale. A mention in
   a comment is no such configuration; one whose tool is not installed is run by nobody: name it
   in the hand-over.
2. `aletha verify doctor` until it prints `verify doctor ok`. Break one thing it checks once,
   inside the checkout: rename the build output (for an app without a build, another file
   `doctor` checks, such as Electron's `path.txt`), run `doctor` and read its fix, rename it back
   and see `verify doctor ok` again.
3. `aletha verify drive <feature> --record` for at least one feature, ideally for every one.
   After a pass the command writes the run record `features/<feature>.run.json` and sets the
   map's `status` and `last_verified` itself. After a failure it removes the record and the map
   is a draft again.
4. Check that the evidence survived the run's cleanup at the place `Evidence` names, and that
   nothing the launch started still runs: the stop block of the transcript does not end in
   `aletha cannot stop it`, and `pgrep -fl "$(pwd -P)"` at the top of the repository lists no
   process of the app's start command and no Playwright session (`cliDaemon.js`); check any
   other line it prints with `ps -o command -p <pid>` (measured: during a drive it listed the
   server and the session process, after the pass nothing). `aletha verify cleanup --dry-run`
   looks only at what killed runs left. Correct `Evidence` and `Cleanup` where the run left
   something else than they say; `SKILL.md` is no part of a run record, so that needs no new
   recording.
5. `aletha verify lint .agents/skills/verify-<app> --require-verified`. It passes once one
   feature has a recorded passing run of the files as they are now.
6. Commit the skill folder with its run records `features/*.run.json`, the `.gitignore` change
   the surface's reference asks for, and this generator's folder
   `.agents/skills/create-verification-skill/`: both skills are files of the repository. In local
   mode commit nothing.

Every map starts as `status: draft`, and that is the only `status` you ever write. Never write
`status: verified`, never change `status` or `last_verified` of an existing map, and never edit
a run record: `verified` counts only with the record of a passing run of the current `app.mjs`,
driver and map, and `aletha verify lint` refuses anything else. An edit to one of those three
files after the run makes the record stale; drive with `--record` again.

If no feature passes, the skill stays `status: draft`. That is a result to hand over, not to hide:
commit it as it is, without records.

## 5. Hand over

Tell the user, in this order:

- where the skill is, and the output of `aletha verify list`;
- which features were driven to a recorded pass;
- which are drafts, each with what is missing: a fault in the app, seed data, a credential, an
  action the driver lacks, a surface without a driver;
- what was proved in a stand-in for the real target (a local database in place of the hosted
  one), with every step the stand-in did that the target will not;
- surfaces and features you found and left out.

The map is the repository's maintained record of what was verified. When the app changes, the
maps whose `covers` match the change are updated and their features driven with `--record` again.

Shaped after `create-verification-skill` of pstack (MIT licence,
<https://github.com/cursor/plugins/tree/main/pstack>), adapted to the commands of the `aletha` CLI.
