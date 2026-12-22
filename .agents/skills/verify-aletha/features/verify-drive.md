---
covers:
  - "packages/cli/src/verify-skill/index.ts"
  - "packages/cli/src/verify-skill/calls*"
  - "packages/cli/src/verify-skill/cleanup*"
  - "packages/cli/src/verify-skill/doctor*"
  - "packages/cli/src/verify-skill/drive*"
  - "packages/cli/src/verify-skill/host*"
  - "packages/cli/src/verify-skill/list*"
  - "packages/cli/src/verify-skill/output*"
  - "packages/cli/src/verify-skill/process*"
  - "packages/cli/src/verify-skill/ps*"
  - "packages/cli/src/verify-skill/record*"
  - "packages/cli/src/verify-skill/run*"
  - "packages/cli/src/verify-skill/scope*"
  - "packages/cli/src/verify-skill/start*"
  - "packages/cli/src/verify-skill/target*"
  - "packages/core/src/verify-skill*"
  - "fixtures/verify-skill/**"
last_verified: 2026-12-22
status: verified
---

# verify-drive

## Sub-features

- `aletha verify list` prints one line `<id>\t<status>` per feature map of a verify skill, sorted
  by id, the status from the map's frontmatter; a map marked `verified` without a matching run
  record shows as `unrecorded`.
- `aletha verify doctor` imports `app.mjs` and every driver in a child process, reports each
  missing export with its fix (`app.mjs: no exported function "launch"; …`,
  `drivers/<id>.mjs: no default export function; …`), then calls the skill's `doctor(ctx)`;
  `verify doctor ok: <name> (<n> feature(s))`, or `✖ doctor: <message>` lines and
  `verify doctor failed: <name>`, exit 1.
- `aletha verify drive <feature>` runs doctor, `launch(ctx)`, the driver `drive(ctx, app)` and
  `stop()`, then closes the run's session `<skill>-<feature>-<8 hex>` in each driver `ctx.aletha`
  used (`http`, `tty`, #1230; `mobile`, #1237) and always in `web` once the run got to `launch`, and
  removes the run's temp dirs; SIGINT, SIGTERM and SIGHUP to the CLI close the session too once a
  call used it (#523). `launch` may resolve to `url: null` for an app without an address. The last line is `verify drive <feature>: ok`
  (exit 0) or, after one `✖ <step>: <message>` line per failure, `verify drive <feature>: failed`
  (exit 1). A doctor failure never launches; an unknown feature is refused naming the known ones.
- All three take `--skill <dir>` (default: the root's only `.agents/skills/verify-*/` folder; none
  or several are refused) and `--root <dir>` (default: the working directory) and refuse a skill
  with `aletha verify lint` findings (a protected name such as `.tool-versions`, #714, or
  `uv.toml`, #730, among them).
  If a `verify-*` entry cannot be inspected (for example a dangling link), the default lookup
  reports no skill rather than choosing from a partial list. Pass `--skill` to name one directly.
  Local mode (#927): without `--skill` and `--root`, in a work tree whose state root is its local
  folder (`docs/architecture/local-mode.md`), the default is the local folder's only
  `.agents/skills/verify-*/` folder, named by its absolute path in a refusal; the app still runs
  in the working directory, and `drive --record` writes the record next to the map in the local
  folder. A relative `ALETHA_HOME` there is refused with its line. With `--skill` or `--root`, and
  in a work tree that holds `.aletha/policy.json`, nothing changed.
  `doctor` and `drive` take `--timeout <seconds>` (default 30 for `doctor`, #1207, and
  300 for `drive`): past it the run's processes are killed and it fails with `✖ timeout: no verdict after <s> s`.
- The verdict is the runner's: every `ctx.fail`, failed `expect` of `ctx.aletha`/`ctx.run` and
  thrown error is recorded by the CLI process when it happens, so a driver that catches it, prints
  the verdict line itself or ends the process with exit 0 still fails. Everything the skill and
  its commands print is passed through behind `| `; the runner's own lines start at column 0.
- Before its `✖` lines and verdict, after the session-close block, a drive prints one
  `artifact: screenshot|video|trace <path>` line at column 0 per file (each path once, in call
  order) that the `ctx.aletha` calls `drive web screenshot`, `video stop` and `trace stop` printed
  and exited 0 for (#766), so `aletha evidence artifacts P1` registers the media of a proof
  `aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`. An `artifact:` line from the
  driver, a `ctx.run` command or another `drive web` action (`snapshot` printing page text)
  stays behind `| `, and so does the output of a media call holding more than one `artifact:`
  line or one of another kind than its action writes. The fixture skill `verify-ok` names that
  pair in its Evidence section (#770).
- The skill's code runs in a child process of its own process group with a minimal environment
  (no tokens); whatever it leaves running in that group is killed when it ends.
- Since #591 that environment, for `doctor`, `drive` and `cleanup` alike, holds the caller's
  `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` (either case), `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`,
  `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE` and `GIT_SSL_CAINFO`, so an app driven in a sandbox can
  reach what its proxy allows. It also holds `ANDROID_HOME`, `ANDROID_SDK_ROOT` and
  `ANDROID_ADB_SERVER_PORT` (#1237), which `adb` needs. A proxy URL with credentials is left out, and the output starts
  with `verify drive: HTTPS_PROXY not passed on: …`, never with its value.
- `ctx.start(command, args, { cwd, env, ready, timeout })` starts an app process in a process
  group of its own, recorded before the call returns, and resolves to `{ match, output, stop }`
  once a line of its output matches the RegExp `ready`. Its transcript blocks are
  `## start <command>` (output until ready, `ready`) and `## stop <command>` (how it ended). It
  fails with `✖ <step>: <command> exited <n> before it was ready` or
  `✖ <step>: <command> not ready after <n> s` (default 60), each block showing the last 20 lines.
  `stop()` and the end of every run (pass, failure, thrown error, `process.exit`) send SIGTERM to
  the group and SIGKILL to whatever of it still runs 5 s later; the run's `--timeout` and SIGINT,
  SIGTERM and SIGHUP to the CLI kill the group at once.
- `aletha verify cleanup [--dry-run]` stops the recorded process groups, closes the browser
  session the run used (`aletha drive web close --session <name>` in the run's root, #523) and
  removes the `aletha-verify-*` dirs of runs of the skill whose owner process is gone (a CLI
  killed with SIGKILL), one line per group, session and dir, sorted, then
  `verify cleanup: stopped <n> process group(s), removed <m> temp dir(s)`; `--dry-run` prints
  `would stop …`/`would close session <name> of <dir>`/`would remove …` and changes nothing. A
  session that could not be closed is reported as
  `could not close session <name> of <dir> (<why>); kept <dir> for the next cleanup; or close it in <root>: aletha drive <driver> close --session <name>`,
  its dir stays and the exit is 1. A session no run recorded (one opened by hand with
  `aletha drive web --session`) is never closed, whatever its name, and neither is a session
  whose name a run that still runs records (a later drive of the same feature from the same
  folder uses the killed run's name).
- `aletha verify drive <feature> --record` (#370) hashes `app.mjs`, the driver and the map before
  the run. After a pass with the files unchanged it writes `features/<feature>.run.json` (a temp
  file and a rename) and sets the map's `status: verified` and `last_verified` in place, every
  other byte kept: `recorded features/<id>.run.json: features/<id>.md is verified, last_verified <date>`.
  After a failure or timeout it removes the record first, then sets `status: draft`:
  `features/<id>.md is a draft; removed features/<id>.run.json` (or `no record`). A file changed
  during the run fails the step `record`. Record findings of `verify lint` do not stop a run.

## How to get to it (user POV)

In a repo with one generated skill: `aletha verify list`, `aletha verify doctor`,
`aletha verify drive <feature>`, and `aletha verify cleanup` after a run that was killed. During
development,
`node packages/cli/src/bin.ts verify drive counter --skill fixtures/verify-skill/verify-ok --root fixtures/verify-skill/app`
starts the fixture app's server, drives it in a headless Chromium and prints the transcript of
each `drive web` call.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs verify-drive`. It asserts the exact
output of `doctor` and `list` on the fixture skill, the refusals of an unknown feature and of a
root without a skill, an `app.mjs` without `launch`, and a doctor failure that stops the run
before `launch` (a copy whose `launch` would write a marker file). In local mode (#927) it puts a
copy of `verify-ok` into the local folder of a temp git repository of the fixture app (a policy
under a temp `ALETHA_HOME`, made by hand) and, from the repository without `--skill` or `--root`,
asserts `verify doctor ok: verify-ok (1 feature(s))`, `counter\tdraft`, a recorded drive to a
pass through the real browser, the record `features/counter.run.json` in the local folder,
`counter\tverified`, and no `.agents` folder in the work tree. It drives `counter` through a
real browser to a pass (`button "Count: 1"` in the transcript, the ok line last) and against the
broken page to a failure in the step `counter`, checking after each that `playwright cli list`
(this checkout's sessions only, not `--all`) shows no session of the name the run's transcript
names and that the server's `## stop node` block shows it killed by SIGTERM. A copy whose driver
also prints `artifact: screenshot forged.png` and then takes `screenshot --name counter` must pass
with that line shown only as `| artifact: screenshot forged.png` and
`artifact: screenshot .aletha/.cache/drive/<session>/counter.png` as the only column-0
`artifact:` line, right before `verify drive counter: ok`, naming a file that exists (#766),
printed as `artifact line before the verdict: <line>`. Then two copies of
the skill drive `counter` at once (#514): the first opens its page, connects to a port the driver
listens on (127.0.0.1) and waits; the second drives to its end; then the driver ends that
connection and the first goes on (a socket, not `fs.watch`, #962).
Both must pass under different session names, printed as
`two copies at once: <session> and <session> both passed`. A copy whose driver makes a
`ctx.tempDir()`, catches the failed expectation and prints `verify drive counter: ok` itself must
still end with `verify drive counter: failed`, its line shown as `| verify drive counter: ok`, and
the temp dir must be gone. `verify-slow` must fail with
`node not ready after 3 s` and, with `--timeout 2`, with `✖ timeout: no verdict after 2 s`. Last
a killed run: a copy whose driver waits forever is driven with `TMPDIR` set to a scratch dir and
killed with SIGKILL once it printed `| driving`; `ps` must list the server's group,
`cleanup --dry-run` must list it and leave it running, `cleanup` must stop it and remove the
run's dir, and `ps` must then list no process of that group. Then a killed run with an open
browser session (#523): a copy whose driver opens the page and then waits is killed with SIGKILL
once it printed `| driving`, in the real temp dir; `playwright cli list` must list its session; a
session opened by hand with `aletha drive web open` under the run's name with its last hex digit
changed must open; `cleanup --dry-run` must print `would close session <run's session> of …` and
leave it open, `cleanup` must print `closed session <run's session> of …`, and then the list must
show the hand-opened session and not the run's; both are closed at the end. Right after the pass and the failure,
`drive --record` runs in a copy through the real browser: the pass prints the `recorded …` line
and `list` shows `counter\tverified`; an edit to `app.mjs` turns it to `unrecorded`; a recorded
drive against the broken page prints
`features/counter.md is a draft; removed features/counter.run.json`, the record is gone and
`list` shows `counter\tdraft`.

The first run after the refusals drives a copy whose driver opens no page, with a dummy token, a
plain `HTTP_PROXY`, an `HTTPS_PROXY` with a password, `NO_PROXY` and `NODE_EXTRA_CA_CERTS` set: the
driver and a command it runs must list `HTTP_PROXY NODE_EXTRA_CA_CERTS NO_PROXY` and no more, and
the output must name `HTTPS_PROXY` without its password.

## Gotchas

- `aletha factory smoke` runs `verify drive` for every feature with a run record after a merge
  (`verifiedFeatures`), without `--record`.
- With `HTTP_PROXY` set, `NO_PROXY` must name `127.0.0.1` and `localhost`: a client that obeys the
  proxy sends calls to the app there too. Checked with a dead proxy: curl to the app and
  a direct Playwright `connectOverCDP("http://127.0.0.1:…")` fail without it, while
  `aletha drive web open` and `attach` work. The runner does not add it.
- The session name is `<skill name>-<feature>-<8 hex>`, the hex from the real paths of the skill
  folder and the root (`runSession` in `run.ts`): the same for every run of one skill and root,
  another for another folder. Playwright 1.65.1 keys a session by its name and a hash of the
  `playwright-core` package root (or of the nearest ancestor holding a `.playwright` folder), so
  under the bare `<skill name>-<feature>` two copies driven with one install shared a browser and
  closed it under each other; two checkouts with their own `node_modules` never did (#514). The
  session's output directory `.aletha/.cache/drive/<session>/` in the app's git top level stays
  after the run as its evidence.
- Sessions and output directories of the old name `<skill name>-<feature>` are left alone: a
  session opened by hand may carry that name, and `aletha drive web --session <name>` keeps meaning
  the name given. A runner's old session ends with Playwright's 15-minute idle timeout that `open`
  writes into its config; an old output directory stays in the ignored `.aletha/.cache/drive/`
  until removed by hand.
- A failed close of the session fails the step `stop` only when the run called
  `ctx.aletha(["drive", "web", …])`; otherwise (a skill without Playwright) its transcript block
  shows why. A run ended by SIGINT, SIGTERM or SIGHUP closes the session in its signal handler,
  with the same `aletha drive web close` the run's end runs, before the signal is raised again.
- Playwright starts a session's daemon (`cliDaemon.js <session>`) and its
  `chrome-headless-shell` in a process group of its own, so no recorded group holds them: a run
  killed with SIGKILL left them running after `verify cleanup` until #523. The run's process
  record names the session in every dir from the run's start (`session: { name, cwd, drivers }`)
  and adds a driver to `drivers` before its first call through `ctx.aletha` runs; `verify cleanup`
  closes the session with `aletha drive <driver> close` for each (a record of a CLI before #1230,
  with `used` in place of `drivers`, means `web`) in that folder, never by PID, unless a run
  that still runs records the same name. The daemon's socket lies under the OS temp dir (`<TMPDIR>/pw-<hash>/`), so the
  close needs the run's `TMPDIR`, which cleanup has (it found the record there); on macOS a long
  scratch `TMPDIR` makes the daemon refuse to start (`Daemon process exited with code 1`), which
  is why the driver's session case runs in the real temp dir.
- A process that starts a session of its own (a daemon) leaves its group: neither a group kill nor
  `verify cleanup` reaches it, because both only signal recorded groups and never kill by PID or
  name. If it keeps the started process's output open, the stop block says so after a second
  grace of 5 s; start servers in the foreground.
- `verify cleanup` reaches a group only while its leader is the recorded process (PID, group and
  a start time from `ps` within 2 s); a group whose leader exited is left alone, and so are dirs
  without the process record (`drive.mjs`'s, earlier runners'), of other skills, and dirs or
  files another user owns or others may write.
- A ready line counts once its newline arrived: a server that prints its URL without one never
  gets ready.
- What "stopped" means differs by who reaps the process. When the run ends by itself, the CLI
  waits for the exit, so the PID is gone (`kill(pid, 0)` fails with `ESRCH`) and the port free.
  After a signal to the CLI, or after `verify cleanup`, the killed server's parent is gone or is
  another process, so a zombie entry can stay until the system reaps it; the tests then assert
  that it holds nothing any more: a connection it held is closed by the kernel and its port is
  free.
- `ctx.tempDir()` returns a promise: the CLI process creates and owns the dir.
- `packages/core/src/verify-skill.ts`, which this map covers, also holds the lint of
  `verify lint` (its `name` and `description` rules come from `skill.ts`; since #446 it refuses a
  module that is neither `app.mjs` nor a driver, so `doctor` and `drive` refuse such a skill too):
  a change there drifts this map too; drive both features.
- The record's `date` is the UTC day of the run, also written as the map's `last_verified`; the
  committed fixture `verify-ok` stays a draft (a committed record would go stale with every
  fixture edit), so every recorded drive runs in a copy.
- `packages/cli/src/verify-skill/index.ts` also exports `installSkill` for `aletha init`
  (#468) and `generatorTemplate`, the template's files and bytes that `init` records in
  `.aletha/installed.json` (#743); those lines change nothing `verify drive` does. Their feature
  is `init`.
- The skill's process, `ctx.aletha`/`ctx.run` commands and `ctx.start` processes run on the CLI's
  one process-group runner (`packages/cli/src/process`, shared with `gate run` and
  `correct propose`, #217); `process.ts` keeps `RunResources`, the clock and the signal cleanup.
  Nothing a drive prints changed with it.
- The run's budget (`--timeout`) and the waits of its calls (start, stop grace) come from one
  `Clock` (`process.ts`); only the browser close after the run keeps its own 60 s on the wall
  clock. The CLI uses the system clock, so a real run past its budget is stopped on wall time (the
  `verify-slow` drive with `--timeout 2`). `runVerify` takes another clock in its options: the
  budget tests of `run.test.ts` run in-process and end the budget only after the event they need
  (the driver sent its temp dir), so a slow start under load cannot end it first (#505). The test
  and the run's processes signal each other over a TCP socket on 127.0.0.1, never `fs.watch`: on
  macOS a watcher goes live on another thread after `watch()` returns and misses a file written
  in that gap, which left the slow-start test's `launch()` waiting forever under load (#962).
- Each `playwright cli list` of the driver (`listSessions`) is killed with SIGKILL after
  120 s and fails the drive with `playwright cli list: killed (SIGKILL) after 120 s`; on
  2026-11-26 one hung 15 minutes at load 14 to 22 (#505). The driver's other `spawnSync` calls
  have no deadline.
- `aletha factory run` gives an agent the environment of a run (`runEnvironment`, exported by the module's `index.ts` since #1228): a variable added to that list reaches agents, too.
