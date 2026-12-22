# Verify skill (V-1)

V-1 asks for a repo interview that writes a `verify-<app>` skill: Launch, Doctor, Drive, Evidence,
Cleanup, Helpers and a seed feature map (PRD J1 steps 3 and 4). Aletha has no model of its own
(`principles.md`, 1), so the work is split (#14):

- **Judgment in a skill.** The interview is the skill `create-verification-skill`, which the user's
  harness runs (#371). It starts from a skeleton that `aletha verify new <app>` writes (#351).
- **Checks in the CLI.** Everything about the generated folder that can be checked without a model
  is CLI code in `packages/cli/src/verify-skill/` (command `aletha verify`), with the rules as
  pure functions in `packages/core/src/verify-skill.ts`. The CLI module is not
  `packages/cli/src/verify/`: that folder is the web driver, covered whole by the `drive-web` map.

## The contract

A skill folder, in a user's repo `.agents/skills/verify-<app>/`, holds:

| Path                     | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SKILL.md`               | Frontmatter `name` equal to the folder name, matching `^verify-[a-z0-9]+(-[a-z0-9]+)*$`, of at most 64 characters; `description` of 1 to 1024 characters containing `Use when`. These are the rules of `aletha skills lint`, defined once in `packages/core/src/skill.ts` (`skillFrontmatterRules`), plus the `verify-` prefix. Body H2s exactly `Launch`, `Doctor`, `Drive`, `Evidence`, `Cleanup`, `Helpers`, in order, none empty. |
| `app.mjs`                | A regular file exporting `doctor(ctx)` and `launch(ctx)` (`aletha verify doctor` checks the exports).                                                                                                                                                                                                                                                                                                                                 |
| `features/README.md`     | The feature-map format and "Adding a feature"; no list of the features (no table line, no line naming a map file): the folder is the list (#294, #351).                                                                                                                                                                                                                                                                               |
| `features/<id>.md`       | At least one; `<id>` kebab-case; each valid by the feature-map rules of `aletha map lint`. `status: verified` only with a matching run record (below). Other files in `features/` are allowed.                                                                                                                                                                                                                                        |
| `features/<id>.run.json` | The run record of a feature (#370), written only by `aletha verify drive <id> --record` and committed with the skill; needed by a map with `status: verified`.                                                                                                                                                                                                                                                                        |
| `drivers/<id>.mjs`       | Exactly one regular file per map, nothing else in `drivers/` (dotfiles aside, but a dotfile module is refused as below).                                                                                                                                                                                                                                                                                                              |
| any other module         | None: a `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts` file anywhere but `app.mjs` and `drivers/<id>.mjs` is refused ("move it into app.mjs or a driver", #446), since no run record binds it.                                                                                                                                                                                                                                        |

No placeholder outside code in `SKILL.md` or a map (`TODO`, `TBD`, angle-bracket markers). Nothing
in the folder, at any depth and in any case, carries a name this repo's policy or the policy
`aletha init` writes (`INITIAL_PROTECTED_PATHS`, [init-policy.md](init-policy.md)) protects
wherever it is (`scripts/`, `AGENTS.md`, `CLAUDE.md`, the lockfiles and config of pnpm, npm, Yarn
and Bun, `tsconfig*.json`, `eslint.config.*`, `.gitattributes`, `CODEOWNERS`; since #693 also the
manifests, lockfiles and toolchain files of Maven, Gradle, Cargo, Python, Composer and Go, such as
`pom.xml`, `Cargo.lock`, `rust-toolchain.toml`, `pyproject.toml`, `requirements*.txt`,
`composer.json`, `go.sum`, with the fix "the skill runs with the repo's own dependencies", and
their lint and compiler config, such as `clippy.toml`, `ruff.toml`, `phpstan*.neon*`,
`.golangci.*`, with the fix "the skill is plain .mjs under the repo's own config"; since #714 the
toolchain version files `.java-version`, `.sdkmanrc`, `.tool-versions`, `.python-version`,
`.php-version` and `.go-version`, which pick the compiler and runtime the gate runs on, and since
#730 uv's and Poetry's settings `uv.toml` and `poetry.toml`, both with the dependencies fix) or
`package.json`: in a repo Aletha guards, a
generated skill holding one would send every PR that touches it to a human. That list's folders and
wrapper scripts (`.mvn/`, `.cargo/`, `gradle/…`, `requirements/…`, `mvnw`, `gradlew`) stay allowed:
a skill has no reason to copy them. Other folders, such as
`references/`, are free, but hold no module: helpers are functions in `app.mjs` or a driver, and a
driver that shares code imports it from `app.mjs`, which every run record binds (below). The
frontmatter is read with the feature map's YAML subset: scalars, lists, `>` and `|` block scalars,
and one level of nested maps.

## `aletha verify lint <skill-dir>`

Reads the folder and checks the contract without running any of its code. `cli/src/verify-skill`
walks the folder with `lstat` and never follows a symlink inside it: each entry goes to core with
its kind, a symlink with its raw target and whether it resolves out of the folder. A symlink out of
the folder is a finding; one inside is listed but is no regular file, so it cannot stand in for a
required file, a map or a driver. The folder itself may be reached through a symlink; its real
folder's name is the name checked. Core (`lintVerifySkill`) gets the entries and the texts of
`SKILL.md`, `features/README.md` and the maps (`verifySkillTextFiles` names them) and returns the
findings and the features (`id`, `map`, `driver`, and the map's `status`).

Report order, each group sorted by file and line, one line per finding naming the rule and its fix:
structure (symlinks out, `features` and `drivers` not folders), required files, `SKILL.md`
(frontmatter, sections, placeholders), each map (`lintFeatureMap`, the same findings and messages as
`aletha map lint`), map and driver pairs, the README rule, modules outside `app.mjs` and `drivers/`
(none for a path that carries a protected name), protected names. `SKILL.md` and the maps
share one implementation: `lintMarkdownContract` in `core/src/feature-map.ts` takes a frontmatter
schema, the required sections and the file kind. A path that is no folder with a `SKILL.md` is
refused with one line `verify lint: cannot read <dir>: <reason>`.

### State machine maps

A driver checks one journey. For a stateful feature a map may also declare the machine and what
must never happen in it (#1096): one fenced block `aletha-states` under `## Sub-features`, data
only.

```aletha-states
{
  "schema": 1,
  "states": ["open", "paid"],
  "initial": "open",
  "events": ["pay", "cancel"],
  "transitions": [
    { "from": "open", "event": "pay", "to": "paid", "outcome": "charge" },
    { "from": "open", "event": "cancel", "to": "open", "outcome": "ignore" },
    { "from": "paid", "event": "pay", "to": "paid", "outcome": "refuse" },
    { "from": "paid", "event": "cancel", "to": "open", "outcome": "refund" }
  ],
  "rules": [
    { "name": "refund-only-paid-orders", "event": "cancel", "outcome": "refund", "from": ["paid"] }
  ]
}
```

Every state has exactly one transition per event; an event that changes nothing stays in its state
with an outcome that says so. A rule reads: `event` may give `outcome` only in the states of `from`
(none: never). It is the only form of rule. `core/src/state-map.ts` holds the schema and the walk:
breadth first from `initial`, judging every transition of a reached state, so a broken rule comes
with a shortest event trace, ties in the order the transitions are declared. A state no path
reaches is a finding of its own, and its transitions break no rule.

    aletha map states .agents/skills/verify-web/features/order.md
    aletha map states .agents/skills/verify-web/features/order.md --mermaid

The first prints the counts, the second a Mermaid `stateDiagram-v2`. `map lint` and `verify lint`
report the same findings and accept a map without a block. The block is part of the map, so editing
it makes a recorded run stale.

A misspelt fence (`aletha-state`, `Aletha-States`) and a block indented by four spaces are ordinary
code to both lints, which say nothing; `map states` refuses such a map, so run it once after adding
a block.

Limits: the check judges the declared graph, never the code, and a machine that passes marks no
feature verified. A trace is a question to the code: replay it there before calling it a bug. One
machine per map, no guards, data or time, no rule over several steps; what a model leaves out
(other sessions, a harness or a disk that fails) belongs in the text beside it. The first model is
the stop guard's, in `verify-aletha`'s `features/hook-stop.md`: `cli/src/map/states.test.ts`
compares each of its edges with `guardStop`, and replays the trace of the early release fixed in
#343 against the real guard, which asks for the hand-over instead.

### Stale maps

`aletha map drift --base <ref>` judges one branch: covered files changed, the map did not. The daily
care of V-6 asks the other question of the main line: which verified maps describe code that has
moved on? `aletha map stale [--ref <ref>] [--root <dir>] [--format text|json]` answers it from git
objects alone (`core/src/map-stale.ts`, pure; `cli/src/map/stale.ts`):

- **Start.** The commit on the first-parent history of `--ref` that last verified the map: the later
  of the last commit that moved its `last_verified` forward and the last write of its run record. A
  date that is lost and comes back, or moves back, verifies nothing. The commit, not
  the date, so a change later on the same day counts. An edit of the map that changes neither
  verifies nothing. A map driven again on the same day without a record therefore stays listed.
- **Limits of the start.** History is read by path, so a renamed map counts as verified by the commit
  that renamed it. With squash merges the start is the merge, not the drive: a covered change that
  landed on the main line between the drive on a branch and that branch's merge counts as verified.
- **Stale.** A later commit adds, changes or deletes a file the map's `covers` match (the matcher of
  `map drift`), the map and its record left out. Listed with commits, files and days, by the number
  of files, then name. Days run to the judged commit, so the output does not depend on the clock.
- **Told apart.** A verified map whose `covers` match no file at the ref: its code is gone. A map with
  `status: draft` or `stale` claims nothing and is only named.
- **Exit codes.** 0 whatever it finds: it displays, the care loop decides. 1 for an invalid map, an
  unknown ref, a shallow or partial clone or a directory outside git.

## `aletha verify new`

`aletha verify new <app> [--root <dir>]` (#351) writes the skeleton the generator skill starts
from, `<root>/.agents/skills/verify-<app>/`, and prints
`created: .agents/skills/verify-<app> (<n> files)`. The files are data, not code: the folder
`cli/src/verify-skill/template/verify-app/` next to the command's source (`new.ts`), copied file
by file with every `<app>` replaced by the name. A template file that would be code in this repo
is stored with `.txt` appended (`app.mjs.txt`) and written without it: to the gate's `dead-code`
check an `app.mjs` under `packages/` that no entry point reaches is an unused file. The command
adds the empty `drivers/` itself, since git keeps no empty folder.

The skeleton holds `SKILL.md` (`name: verify-<app>`, a placeholder `description`, the six sections
with one angle-bracket placeholder line each and, in inline code, the commands that are the same
in every repo), `app.mjs` (its `doctor` and `launch` fail with
`app.mjs is not written yet: write doctor and launch for this app`) and `features/README.md`: the
map format, the sentence that the folder is the list, `aletha verify list`, the rule that only
`aletha verify drive <id> --record` sets `verified`, and "Adding a feature". That README comes
from the CLI and not from a model, so every repo gets the shape of #294: no table and no line per
feature, which is what made each new map a merge conflict here.

It is a draft on purpose. `verify lint` on the fresh skeleton exits 1 with the missing feature map
and one placeholder finding for the description and each section: the list of what the generator
still has to write. It writes no map and no run record, so nothing can be `verified` before a
recorded drive; once the placeholders are written out and a map with `status: draft` and its
driver are added, `verify lint` passes with `0 verified` and `--require-verified` refuses it.

Refusals, one line `verify new: <reason>` each, exit 1, checked before anything is written: an
`<app>` that is not kebab-case or makes `verify-<app>` longer than a skill name may be (64); a
`--root` that is no folder; an existing `.agents/skills/verify-<app>` (a broken symlink too); a
template folder that is missing or empty. The last is what the bundle `tools/vendor/aletha.mjs`
answers: it does not carry the template, and shipping templates is the publishable build's job
(#30). An IO error (a file where `.agents/skills` belongs, a folder that may not be written) is
`verify new: cannot write .agents/skills/verify-<app>: <reason>`; what the command had created
by then is removed again, so the next try is not refused by the rest of the first.

## `aletha verify doctor|list|drive <feature>`: the runner

The CLI runs a skill; a generated skill has no runner of its own and never prints its own verdict.
Each command takes `--skill <dir>` (default: the only `<root>/.agents/skills/verify-*/` folder;
none or several are refused naming `--skill`) and `--root <dir>` (the app's repository, default
the working directory), both explicit paths, so a skill outside the current repository runs too.
`resolveTarget` (`cli/src/verify-skill/target.ts`) loads the skill with `loadVerifySkill`, the
function `verify lint` uses, and refuses a skill with findings (a symlink out of the folder among
them) naming `aletha verify lint <dir>`; the run-record findings do not count, so a skill whose
record went stale can be driven and recorded again. `list` prints `<id>\t<status>` per map, sorted
by id; the status comes with the lint's features, and a map marked `verified` without a matching
record shows as `unrecorded`.

`doctor` and `drive` start the CLI itself again (`process.execPath` with `process.argv[1]`, so it
works from sources and from the bundle) as the hidden `aletha verify host`: a child process that
leads its own process group, runs with a minimal environment and gets the run (skill and root as
real paths, the feature, the session, the drivers) as its first IPC message. Variables that pass:
`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TZ`, `TERM`, `LANG`, `LC_*`, `CI`,
`XDG_*_HOME`, `PNPM_HOME`, `COREPACK_HOME`, `NODE_COMPILE_CACHE`, `PLAYWRIGHT_BROWSERS_PATH`,
`ALETHA_PLAYWRIGHT`, the way out of a sandbox (below), plus `NO_COLOR=1` and `FORCE_COLOR=0`; no token (`GH_TOKEN`, `GITHUB_TOKEN`
and the enterprise names the proof environment drops) and no other `ALETHA_*` or `GIT_*` but
`ALETHA_DB_*`, the database URLs `aletha drive db --postgres-env` reads (#1230).

The way out of a sandbox (#591) is the proxy, `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` in
either case, and the CA bundles `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE`,
`REQUESTS_CA_BUNDLE` and `GIT_SSL_CAINFO`. The skill's process gets them, and so does what it
starts and Playwright's launcher; `aletha verify cleanup` closes a session with the same
environment. A proxy URL can hold a user name and a password, and a run's output becomes evidence,
so one with credentials is left out and one line names the variable, never its value
(`verify drive: HTTPS_PROXY not passed on: …`). What a program does with them is its own:

- Chromium reads the proxy variables on Linux only and takes no CA from the environment, so a page
  that needs the sandbox's CA needs it in the system's or the user's trust store.
- `NO_PROXY` must name `127.0.0.1` and `localhost` when `HTTP_PROXY` is set. The runner does not
  add them, and a client that obeys the proxy (curl, or a driver's own
  Playwright `connectOverCDP` on an `http:` address) otherwise sends its calls to the app there.
  `aletha drive web open` and `attach` do not need it.
- Node's own `fetch` reads the proxy variables only with `NODE_USE_ENV_PROXY=1`, which does not
  pass: an app that needs it gets it in the `env` of `ctx.start`.

The child imports `app.mjs` and every driver and runs the steps, reporting each step's begin and
end; it forwards every `ctx` call to the CLI process, which executes it. The contract the skill
sees:

- `app.mjs`: `doctor(ctx)` (reads only; fails with `ctx.fail("<what is missing>; <fix>")`) and
  `launch(ctx)`, resolving to `{ url, stop }`, `url` null for an app without an address, such as a
  command (#1230); `stop()` stops only what `launch` started. A server
  is started with `ctx.start`, so the runner owns it; `stop` is then the `stop` `ctx.start` gave.
- `drivers/<id>.mjs`: `export default async function drive(ctx, app)`, `app` being what `launch`
  resolved to. It passes by resolving; it fails by throwing, by `ctx.fail`, or by a failed
  `expect`.
- `ctx`: `root`, `skill`, `feature`, `session` (`<skill name>-<feature>-<8 hex>`, the hex from the
  real paths of the skill folder and the root, so stable across runs of one skill and root and,
  short of a hash collision, not shared by two folders that drive with one Playwright install,
  #514),
  `fail(message)` (throws), `tempDir()` (a promise of an `aletha-verify-*` dir with the owner
  marker `.aletha-verify-pid`, removed at the run's end), `aletha(args, expect)` (the CLI that
  runs the runner) and `run(command, args, expect)`. Both run in the app's root in a process group
  of their own and resolve to `{ code, out }`; `expect` is `{ label?, exit? (0), includes?,
excludes? }`. Each prints a transcript block (`## <label>`, `$ <command>`, the output, `exit <n>`)
  with the launched URL shown as `<url>`. `start(command, args, { cwd, env, ready, timeout })`
  starts a process that outlives the call (below).

Steps: `doctor` (exports first, each missing one reported with its fix, then `doctor(ctx)`), and
for a drive `launch`, the feature id and `stop` (whenever `launch` resolved to something with a
`stop`). After the child ended the CLI kills the rest of its group, closes the session
`<skill name>-<feature>-<8 hex>` in each driver `ctx.aletha` used (`web`, `http`, `tty`) with
`aletha drive <driver> close` once the run got to `launch` (a session that is not open is no error;
a failed close fails the step `stop`), and removes the temp dirs. `drive web close` always runs, since
a driver can open a browser through `ctx.run`; its failure is only shown when `ctx.aletha` did not use
`drive web`, so a skill without Playwright needs none. The first
`drive http` call of a run drops what a killed run left in its session; the session's output directory stays as the evidence.
`--timeout <seconds>` (default 300 for `drive` and 30 for `doctor`, #1207: a doctor starts no app, so one that hangs should not hold a session for five minutes) bounds the whole run with an `AbortSignal.timeout`, no timer
of its own: at the budget every group is killed and the run fails with
`✖ timeout: no verdict after <s> s`. The doctors under `fixtures/verify-generated/`
build, download and start nothing: they read files and at most ask a tool for its version or, offline,
for what is installed (`uv sync … --check`, `go list`, `cargo tree`). On 2026-12-22 those of the six
JavaScript apps, of Python, of the HTTP API and of the terminal app each ended in under 2 s (macOS;
Electron without its binary, Angular without a build); Go, Rust, PHP and Spring were not measured.
SIGINT, SIGTERM and SIGHUP kill the groups, close the
session in each driver a call used (the same `aletha drive <driver> close`, synchronous in the
handler) and remove the temp dirs before the signal is raised again (#523).

**The verdict.** The CLI records every failure when it happens: a `ctx.fail`, a failed `expect`, a
malformed call, a step's error. A pass (`verifyVerdict` in `core/src/verify-skill-run.ts`) needs
no recorded failure, every step reported resolved, the child's end-of-run message and its exit
code 0, and no timeout; anything missing is a failure naming its step. So a driver that catches a
failed `expect`, prints `verify drive <feature>: ok` and exits 0 still fails. Everything the skill
and its commands print passes through as lines prefixed `| `, a partial line ended before the
runner's next line, controls removed, and every text of the skill the runner prints itself (a
label, a message) is put on one line: only the runner writes at column 0. The report goes to
stdout in order; its last line is `verify drive <feature>: ok` (exit 0) or, after one
`✖ <step>: <message>` line per failure, `verify drive <feature>: failed` (exit 1); `doctor` ends
with `verify doctor ok: <name> (<n> feature(s))` or `verify doctor failed: <name>`. Before those
lines, after the session-close block, on a pass and on a failure, the runner prints one
`artifact: screenshot|video|trace <path>` line per file (each path once, in call order) that the
`ctx.aletha` calls `drive web screenshot`, `drive web video stop` and `drive web trace stop` it ran
itself printed in their output and exited 0 for (#766), so `aletha evidence artifacts` registers
a drive's media. These are runner lines: an `artifact:` line from the skill's own output, a
`ctx.run` command or any other `drive web` action (`snapshot`, `console` and `eval` print page
text) stays behind `| ` and is never re-emitted. A media call prints exactly one such line, of its
own kind: output holding more lines or another kind gives none, and `drive web` refuses an
`--out` with a control character, so a path cannot carry a line of its own.

The child runs the skill's code in its own process, so this guards against output and mistakes,
not against code that sets out to defeat the runner: `process.send` and `process._send` are
deleted before the skill's code loads, but code digging into Node internals could forge its step
reports, though no failure the CLI recorded can be taken back. The groups run on the CLI's one
process-group runner (`cli/src/process`: spawn and registration, group kill, budget, signal
forwarding), shared with `gate run` and `correct propose` (#217); `process.ts` keeps what is the
runner's own: `RunResources`, the clock and the signal handlers' cleanup; #369 added the graceful
stop and the clock.

## Processes a run starts: `ctx.start` and `aletha verify cleanup`

An app's server (`vite preview`, `next start`, Electron) must not outlive the run, also when the
run fails or is killed, and nothing may be killed by name or by PID alone (pstack's Cleanup rule:
kill what you started). So the runner owns every process the skill starts
(`cli/src/verify-skill/start.ts`):

- **Start.** `ctx.start` is forwarded like every call; the CLI process spawns the command in the
  app's root (`cwd` relative to it, `env` added to the run's environment) as the leader of a new
  process group and registers the group in `RunResources` (`process.ts`) before anything else
  runs, so the budget, the signal handlers and the run's end reach it from its first moment.
- **Ready.** The runner waits for the first line of the combined output that matches the RegExp
  `ready` (sent as `source` and `flags`; `g` and `y` dropped), never for a guessed time; a line
  counts once its newline arrived. `cwd` must be a folder inside the app's root. The call
  resolves to `{ match, output, stop }`; the transcript block `## start <command>`,
  `$ <command line>`, the output until then and `ready` is printed before the run's next output,
  so the URL `launch` resolves to shows as `<url>` there too. The process ending first fails the
  call with `<command> exited <n> before it was ready` (or `was killed by <signal>`,
  `could not be started: <reason>`); no ready line within `timeout` seconds (default 60) with
  `<command> not ready after <n> s`. Both are recorded in the current step and their block shows
  the last 20 lines. A wait the budget or the run's end cuts short records nothing: the verdict
  names the timeout or the step that did not finish.
- **Stop.** `stop()` (idempotent) and the run's end, before the browser session is closed and the
  verdict printed, send SIGTERM to the group and SIGKILL to whatever of it still runs once
  `VERIFY_STOP_GRACE_SECONDS` (5) are over, the leader or the rest of its group: a leader that
  exits at SIGTERM first does not cut its group's grace short. The block `## stop <command>` shows
  the last 20 lines since ready and how it ended (`killed by SIGTERM`,
  `killed by SIGKILL: still running 5 s after SIGTERM`, or
  `…; the rest of its process group was still running 5 s after SIGTERM and was killed`). The
  budget kills at once, and so do SIGINT, SIGTERM and SIGHUP to the CLI. Every wait runs on a
  `Clock` (`after(ms)` is an `AbortSignal`; `AbortSignal.timeout` in the CLI), so tests abort the
  grace themselves instead of waiting for it.
- **Out of reach.** A process that starts a session or group of its own (a daemonizing server) is
  in no group the runner knows. Neither the run nor `verify cleanup` can stop it without killing
  by PID or name, which is ruled out; when it still holds the started process's output after a
  second grace, the stop block ends with
  `a process that left its process group still holds its output and runs on: aletha cannot stop it`.
  A skill starts servers in the foreground.

**The process record.** Every `aletha-verify-*` temp dir of a run holds the owner marker
`.aletha-verify-pid` (the CLI's PID, as `drive.mjs` writes it) and
`.aletha-verify-processes.json` (`verifyProcessRecord`, `core/src/verify-skill-run-processes.ts`):
the skill's real path, the owner's PID and start time, and in the run's first dir every process
group the run spawned (the skill's host, each `ctx.aletha`, `ctx.run` and `ctx.start` process)
with its leader's start time, rewritten by a rename as each one starts; the dir is the CLI's
`mkdtemp` (mode 700), the files mode 600. Start times come from `ps -o pid=,pgid=,stat=,lstart=`
with `LC_ALL=C` and `TZ=UTC`. Every dir of a drive also names the run's session
(`session`: its name, the root its calls run in, and `drivers`), and the dir that lists the groups
adds a driver to `drivers` just before the first call of it through `ctx.aletha` (#523, #1230):
Playwright's daemon with its browser and the holder of a terminal lead process groups of their own,
so no recorded group holds them. A record of a CLI before #1230 has `used` in place of `drivers` and
means `web`. A group
or session that cannot be recorded (no `ps`, no temp dir) fails the run once, naming why. The run
removes its dirs when it ends; only a CLI killed with SIGKILL (or a crash of the machine) leaves
them.

**`aletha verify cleanup [--skill] [--root] [--dry-run]`** reads the folders directly in the OS
temp dir whose name starts with `aletha-verify-` (a symlink is no folder there, so nothing outside
is looked at) and the process table. A folder or file another user owns or that group or others
may write is skipped: on Linux `/tmp` is shared, and a planted record must not make this user's
cleanup kill this user's own processes. The pure `verifyCleanupPlan` decides the rest: a folder
without the marker, without a valid record, of another skill, or whose marker does not name the
record's owner is never touched; one whose owner runs (same PID and start time) stays. Of the
rest, each recorded group is stopped (SIGKILL to the group) only while its leader is the recorded
process (same PID, group id and start time), the session the run used is closed once in each
driver it names (with `aletha drive <driver> close --session <name>` run by the same CLI in the recorded root and with the
run's environment, the way the run closes it, never by PID), and the folder is removed. A session
no record names, such as one opened by hand with `aletha drive web --session`, is never closed,
whatever its name, and neither is a name a run that still runs records: the name comes from the
skill, feature and root, so a later drive of the same feature reuses the killed run's name.
Start times match within
2 s: Linux's `ps` derives `lstart` from the boot time in `/proc/stat`, whole seconds that move
when the clock is stepped. A group whose leader is gone is left alone even if other processes
still carry its id: the id alone does not prove it is the run's. The report lists
`stopped process group <pgid> (<command>) of <dir>`, `closed session <name> of <dir>` (or
`session <name> of <dir> was not open`) and `removed <dir>`, sorted by folder, and ends with
`verify cleanup: stopped <n> process group(s), removed <m> temp dir(s)`, exit 0; `--dry-run`
prints `would stop …`, `would close session <name> of <dir>`, `would remove …` and changes
nothing. A close that fails prints
`could not close session <name> of <dir> (<why>); kept <dir> for the next cleanup; or close it in <root>: aletha drive <driver> close --session <name>`,
keeps that folder for the next cleanup and makes the exit 1. A skill that no longer passes
`verify lint` can still be cleaned up; a failing `ps` refuses with exit 1 and touches nothing.
Dirs of a run with another `TMPDIR` are found only with that `TMPDIR`, which the close needs as
well: Playwright puts the session's socket below it.

## Run records: `status: verified` only through `drive --record`

PRD J1 step 4: the skill runs once end to end, and if that fails it counts as a draft. A map's
frontmatter `status` could say `verified` by hand, so `verified` needs a run record: the file
`features/<id>.run.json` beside the map, written by `aletha verify drive <id> --record` and
committed with the skill (repo contract; schema `verifyRunRecordSchema` in
`core/src/verify-skill-record.ts`, re-exported by `core/src/verify-skill.ts`, parsed once where the
lint reads it):

```json
{
  "schema": 1,
  "feature": "counter",
  "verdict": "ok",
  "date": "2026-11-24",
  "aletha": "0.0.0",
  "files": {
    "app.mjs": "<sha256>",
    "drivers/counter.mjs": "<sha256>",
    "features/counter.md": "<sha256>"
  }
}
```

- **What it binds.** The feature id; the verdict (`ok` only: a failed run is never recorded); the
  UTC day of the run (`date`, also written as the map's `last_verified`) and the CLI's version
  (`aletha`); and the sha256 of the files the run took from the skill (`verifyRecordFiles`):
  `app.mjs` and `drivers/<id>.mjs`, the code the run executed, and the map, the description it
  verified, hashed without its frontmatter lines `status` and `last_verified` so that the command
  can set them. `SKILL.md` is out: the run never reads it (it is the agent's instructions), and an
  edit there would make every feature's record stale.
- **Other modules: refused, not bound (#446).** A module elsewhere in the skill that `app.mjs` or
  a driver imported could change what a recorded run executed without making its record stale.
  `verify lint` refuses every file with a module extension (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`,
  `.cts`) outside `app.mjs` and the drivers (the contract table above), so the record keeps its
  three files. The other way, binding each imported module, was not taken: finding them needs a
  parse of the imports (the skill's code is never run), which
  cannot follow a dynamic `import()` or `createRequire` with a computed specifier; an import that
  leaves the skill folder would bind repo code, the evidence system's job; and a wider `files`
  list would change the record's shape and make every committed record invalid. None of the three
  generated reference skills had such a module (#372–#374), and the generator template already
  put helpers in `app.mjs` or a driver. What stays outside the record, and so with the reviewer:
  `node:` and package imports, an import that leaves the skill folder, one driver importing
  another (only its own driver is in a feature's record), and a skill file loaded as code without
  one of those extensions: an extensionless file imported by path, a JSON module
  (`with { type: "json" }`), or any file through `createRequire`. Refusing these would need the
  import parse that was not taken.
- **What it does not bind: the app.** The drive exercised whatever `--root` held, but hashing an
  application is the evidence system's job (`evidence.md`: `sourceHash` and `rerun`), not the
  skill's. A record says: these skill files, at this content, passed one run on this day with this
  CLI, against some app. It does not say which revision of the app, on which machine, or that the
  app still passes. Re-drive with `--record` after app changes that matter; a PR's evidence is
  what proves the app.
- **Not a signature.** Nothing secret goes into a record: a record written by hand with the right
  hashes (sha256 of three files) passes `verify lint`. The record is evidence for a reviewer that
  the command ran on these files, in the PR that commits it; it is not proof against forgery.

**Writing.** `drive --record` takes the hashes before the run. After a pass it takes them again: if
a file changed during the run, it fails the step `record`
(`✖ record: drivers/<id>.mjs changed during the run, so it is not recorded; drive again`) and goes
on as after a failure. Otherwise it writes the record (a temp file beside it and a rename), then
sets the map's `status: verified` and `last_verified` in place, every other byte of the map kept
(`setVerifyMapStatus`), and prints
`recorded features/<id>.run.json: features/<id>.md is verified, last_verified <date>`. After a
failed run or a timeout it removes the record first, then sets `status: draft` (keeping
`last_verified`, the day of the last pass) and prints
`features/<id>.md is a draft; removed features/<id>.run.json` (or `; no record`): an interrupted
write leaves a draft or a `verified` map without a record, which the lint refuses, never a
`verified` map with a valid record of a run that just failed. The exit code is the run's; a write
that fails fails the step `record`. Without `--record` nothing is written.

**Checking.** `verify lint` lists the regular files `features/<id>.run.json` and, for each map with
`status: verified`, reads its record and hashes its files (nothing else is opened, so a record
beside a draft is never read) and checks (`verifyRecordProblem`) that the record exists, can be
read, parses by the schema, names the feature, has the map's `last_verified` as its `date` and
names exactly the current hashes. Otherwise one finding at the map's `status` line, after the
contract's findings:
`features/<id>.md:<line> status verified without a recorded passing run of these files (<reason>); run aletha verify drive <id> --record`,
the reason one of `no record features/<id>.run.json`,
`features/<id>.run.json cannot be read: <code>`, `features/<id>.run.json is not valid JSON`,
`features/<id>.run.json is not a valid record: <key>: <message>` (a failing verdict:
`verdict: must be "ok": only a passing run is recorded`), `the record is for feature "<x>"`,
`the record's date <d> is not last_verified <l>`, `the record names <files>, not <files>`,
`missing or unreadable since the recorded run: <files>`,
`changed since the recorded run: <files>`. A record without its map is a finding of its own; a
record next to a `draft` or `stale` map is ignored.

**Skill status.** A skill is verified when at least one feature is verified with a matching record
(pstack proves one feature end to end; later runs cover the rest), otherwise it is a draft. The ok
line is `verify lint ok: <name> (<n> feature(s), <k> verified)`; `--require-verified` refuses a
draft with
`verify lint: <name> is a draft: no feature has a recorded passing run; run aletha verify drive <feature> --record (features: <ids>)`.
The committed fixture `fixtures/verify-skill/verify-ok/` stays a draft: a committed record would go
stale with every fixture edit, so the proofs and tests record in copies.

## The generator skill: `aletha verify install`

The repo interview is the skill `create-verification-skill` (#371), shaped after pstack's skill of
that name (MIT) and adapted to Aletha's commands. It is a product template, the folder
`packages/cli/src/verify-skill/template/create-verification-skill/`: text only (`SKILL.md` and
`references/*.md`), no `scripts/` folder and nothing with a code extension, so `gate:dead-code`
has nothing to judge there. It lies under `packages/`, not under `.agents/skills/`: this repo's
agents do not get it offered as a skill, and its `SKILL.md` is an agent path here.

`aletha verify install [--root <dir>]` (`cli/src/verify-skill/install.ts`) copies the template's
regular files, dotfiles and links left out, to `<root>/.agents/skills/create-verification-skill/`
and prints `installed: .agents/skills/create-verification-skill (<n> files)`. All or nothing: the
folder is claimed with one `mkdir`, so an existing folder, file or link of that name is refused
(`… already exists; nothing written (…)`, exit 1) and left as it is, and a copy that fails removes
the folder again. The template is read next to the module's source (`import.meta.dirname`); a
build without it, such as the bundle under `tools/vendor/`, refuses naming the missing folder
(#30 ships templates in a build). The files it writes are the template's and, as
`references/<id>.md`, the reference of each verifier package the CLI bundles
(`cli/src/verify-skill/verifiers.ts`, #879), refused all or nothing when `verifierReferences`
reports a problem; `generatorTemplate()` lists the same files for `aletha init` and
`aletha update`. `aletha verify install`, `aletha init` and `aletha update` install the
generator with `installSkill`. `aletha init` and `aletha update` also install `correct` (#1205),
the shipped form of the correction skill ([correction-loop.md](correction-loop.md)); `verify
install` does not.
Only `aletha init --local` also installs `groom-task`, `work-task` and `review-task`, without verifier references.
The installed skill is an ordinary skill of the user's repository: `aletha skills lint`
checks it, and `aletha verify lint` does not, since it is no `verify-<app>` skill.

What the skill tells the agent, in five steps: interview the repo, not the user (surface, stack
and package manager, install, build and start, host and port, environment, auth, seed data, what
ready means, whether two instances can run, the features), and stop with a precise report when
the checkout does not build or start; generate with `aletha verify new <app>` (#351) and replace
every placeholder; seed three to five features, each a map and a driver; prove it with
`aletha verify lint`, `aletha verify doctor`, `aletha verify drive <feature> --record` on at least
one feature and `aletha verify lint <dir> --require-verified`, committing the run records with the
skill; hand over what is verified and what stays a draft. A new map is written with
`status: draft`; the text never tells the agent to write `status: verified` or to change `status`
afterwards: the command does.

**References by rule.** Knowledge about a stack or a surface lives only in `references/`, and
`SKILL.md` names no fixed list of them. Framework references move into the verifier packages
(#273, [Verifier packages](#verifier-packages-273)), while `web.md`, `no-driver.md` and the
language reference `python.md` (#818) stay in the template: `references/python.md` for a root
with a `pyproject.toml` (the uv install and its read-only check in `doctor`, a launch of the
environment's interpreter, uvicorn's ready line, a route the server answers by itself as a
feature), read before the install runs. It is no verifier package because Python is a language, no
framework: the reference holds for any Python root. Then
`references/web.md` for everything `aletha drive web` drives (a web UI, and a
Chromium-based desktop app once a session is attached), `references/http.md` for an HTTP API with its
database and `references/tty.md` for a command line or terminal UI (#1230), `references/mobile.md` for an
Android app on an emulator (#1237), `references/no-driver.md`
for a surface none of them drives (the skill is written, `launch` or each driver fails with the reason, the skill
stays a draft),
and `references/<framework>.md` when the folder holds one for the framework the interview found.
How a session is attached to a desktop app is in that framework's reference; while the folder
holds none for it, the app is a surface without a driver. A framework reference comes from a
verifier package (see below): #373's `references/next.md` from `@aletha/verify-next` (#880),
#374's `references/electron.md` from `@aletha/verify-electron` (#882), `references/angular.md`
from `@aletha/verify-angular` (#1146) and `references/spring.md` from `@aletha/verify-spring`
(#1148). `verify install` copies
whatever the template folder holds and adds each verifier's reference: its tests and the
`verify-install` drive take the file count from the folder and `VERIFIERS`.

## Local mode (#927)

In local mode ([local-mode.md](local-mode.md)) a repository's skills live in
`<local folder>/.agents/skills/`, outside the repository. Without `--root` (and, for
`doctor|list|drive|cleanup`, without `--skill`), in a work tree whose state root is its local
folder, the commands default to the state root's skills:

| Command                                     | Default in local mode                                                                                                         |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `verify install`, `verify new <app>`        | Write into `<local folder>/.agents/skills/`; `installed:`, `created:` and the refusals name the absolute path                 |
| `verify list`, `doctor`, `drive`, `cleanup` | The local folder's only `verify-*` skill; the app still runs in the working directory; a record lies next to its map          |
| `skills lint`                               | The local folder's `.agents/skills`, from anywhere in the work tree, paths absolute; nothing may lead out of the local folder |

One function decides it: `localSkillsRoot` (`cli/src/skills/state-root.ts`) asks `stateRoot` of
`cli/src/local` for the work tree around the working directory and returns the local folder when
that is the state root, null outside git or when the work tree is the state root, and the refusal
of a relative `ALETHA_HOME`. `--root`, `--skill` and a directory argument keep their meaning, and
a work tree that holds `.aletha/policy.json` behaves as before. The generator's `SKILL.md` has a
section `Local mode`: the skill folder is the one `aletha verify new` prints, nothing is committed,
and `covers` globs stay paths of the work tree.

## Verifier packages (#273)

A verifier package is `packages/verify-<stack>/`, named `@aletha/verify-<stack>` and
`private: true`, where `<stack>` is a stack `aletha init detect` prints other than `node` and
`vite-react` (`next`, `electron`, `angular`, …), or `spring` (below). Its entry exports `verifier: Verifier`
(`core/src/verifier.ts`): `id` is the stack, and `reference` holds the framework's reference as a
TypeScript string, the text the generator gets as `references/<id>.md`. A string, not a Markdown
file, because the bundle under `tools/vendor/` and the published `aletha` inline TypeScript but
carry no file next to it, and Node imports no Markdown. `verifierSchema` holds the shape: an `id`
from that closed list (the type makes a stack added to `init-detect` a type error until the list
names it), and a `reference` whose first line is its title (`# …`) and which ends in exactly one
newline.
`verifierReferences(verifiers, taken)` turns the bundled verifiers into the files to write,
sorted by path, or refuses with one line per problem: a verifier the schema refuses, one listed
twice, or one whose `references/<id>.md` the template (`taken`) already holds.

Only knowledge one framework needs and no other shares goes into a package. Drivers, the runner,
the map schema and evidence stay in `cli` and `core`, and detection stays in `init-detect` (#675):
the verifier's id is the detected stack, but for `spring`. Every bundled verifier's reference reaches the generator
through `aletha verify install` (#879), next to the template's own references, and the interview
picks the one for the stack it found (principle 1: judgment in the skill). So there is no policy
key, and no npm package of its own: every verifier ships inside `aletha`. The contract is
internal; third-party verifiers would need a published contract package and loading from the
user's dependencies, and publishing is the owner's call. Vite/React has no package, since
`references/web.md` covers it. The first packages are Next.js (#880) and Electron (#882), each
taking over a reference the template held. Angular (#1146, `packages/verify-angular/`) is the
first whose reference never was a template file: #820 generated the Angular fixture's skill
without one, and the package holds what that run measured (the Node.js version the CLI accepts,
analytics off for every `ng`, the repository's build, serving the configured browser output on
`127.0.0.1` at port 0, what a read-only `doctor` compares, and which of it was that fixture's and
no default of Angular). Spring (#1148, `packages/verify-spring/`) is the first for a framework outside
JavaScript. `spring` is no stack: `init detect` prints `stack: none` for a Maven or Gradle root,
because both build any Java repository, and nothing infers Spring from them; the interview finds
`org.springframework.boot` in the build file. So the id is added to the list by name, and the
detection stays as it was. Its reference holds what #850's runs on the `spring` fixture measured,
for a web UI driven with `aletha drive web` (owner's decision of 2026-12-21); an HTTP API with
database state is not covered. Every install gets every bundled reference, whatever the root holds: the
tests install into an empty root and into one with Electron, Angular and a Maven manifest and
compare both with `GENERATOR_FILES` (`cli/src/testing/index.ts`), a list written out by hand and
not derived from `VERIFIERS`, which `init`, `update` and the `update` drive are held to as well.

## Counterexamples: does a driver reject the defect? (#1091)

A passing drive shows that a driver accepts one app. The first generated Vite/React and Next.js
drivers would also have accepted a broken one: their check for a todo of blanks passed on the alert
an earlier step had left on the page (#372, #373). `node tools/verify-controls.mjs` asks the other
question for three drivers under `fixtures/verify-generated/`: it drives the unmodified skill on an
unchanged copy of its reference app and on a copy with one planted fault
(`fixtures/verify-controls/faults.json`).

| Case         | Fault                                                                | Detected when                                   |
| ------------ | -------------------------------------------------------------------- | ----------------------------------------------- |
| `vite-react` | a todo of blanks is dropped without a new alert; an empty one alerts | `todos` fails at the snapshot after the blanks  |
| `next`       | the same                                                             | `todos` fails at the snapshot after the blanks  |
| `electron`   | the first click leaves the counter at zero                           | `counter` fails at the snapshot after click one |

**Verdict.** `detected` needs the unchanged app to pass and the changed one to fail with exactly the
one `✖` line the fault names, at the step it names: one driver's checks can fail with the same words. A changed app that passes is `missed`. All else is `inconclusive`: a red
control, a failed build or launch, a timeout, another or a second failure, a failed cleanup. The exit
is 0 only when every case is detected. A fault is one text edit whose target must be in the source
exactly once, checked before anything runs. Copies, builds and drive output live in one temp folder
that is removed in every case, also when SIGINT, SIGTERM or SIGHUP ends the run (only SIGKILL
leaves an `aletha-controls-*` folder in the temp dir); the apps, installs, skills and their run records are only read.

**To repeat it**, install the three fixtures and the browser as [reference-fixtures.md](reference-fixtures.md)
says (Electron also needs `pnpm --dir fixtures/reference/electron exec install-electron`), then run
`node tools/verify-controls.mjs`, or `--case <id>` for one. It took two and a half to three and a half minutes on an M-series Mac.
`--capture` also writes `fixtures/verify-controls/records.json`: per case the verdict lines of both
drives and the hashes of the app's files, the fault and the skill. `--check-records` judges those
lines again without install or browser and calls a record stale once one of the three hashes
changed; then capture again. A skill that was generated again words its checks anew: drive the pairs,
read where each changed app failed, and set `step` and `failure` in `faults.json` only when that is
the check the fault aims at. No gate runs either: CI has no fixture installs.

**What it proves:** these drivers notice these faults. It is no mutation score and says nothing
about other faults or features. A record is evidence that the command ran, not a signature, as with
a run record, and it does not bind the CLI that ran the drives.

## What the later tickets build on

- `loadVerifySkill(dir)` in `cli/src/verify-skill/lint.ts` is the entry for every `aletha verify`
  command that needs a valid skill; `resolveTarget` adds the default skill and the refusal.
- `ctx.start` and `verify cleanup` (#369): `RunResources.stoppers` holds every started process's
  stop; `RunDirs` (`run-dirs.ts`) makes the run's temp dirs with marker and process record.
- Run records (#370): `loadVerifySkill` returns `records` (`verified` and `unrecorded` ids and the
  record findings) beside `lint`; `verify lint` counts both. #351's `aletha verify new` writes
  every map with `status: draft` and no record, and its `features/README.md` can state the rule as
  the fixture's does: only `aletha verify drive <id> --record` sets `verified`. #371's template
  tells the agent to finish with `aletha verify drive <feature> --record` on at least one feature
  and `aletha verify lint <dir> --require-verified`, and to commit the record with the skill; it
  must not tell it to set `status` by hand. #372 and #373 commit their records produced that way.
- Each subcommand is its own `Command` in its own file of the module, added in
  `cli/src/verify-skill/index.ts`, so `program.ts` keeps one line for `verify`.

This repo's own `verify-aletha` skill predates the contract (a runner under `scripts/`, no
`app.mjs`) and does not pass `verify lint`; its layout is described in its `SKILL.md`.
