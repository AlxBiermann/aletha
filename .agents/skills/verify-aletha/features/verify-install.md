---
covers:
  - "packages/cli/src/verify-skill/install*"
  - "packages/cli/src/verify-skill/template/create-verification-skill/**"
  - "packages/verify-*/src/**"
last_verified: 2026-12-22
status: verified
---

# verify install

## Sub-features

- `aletha verify install [--root <dir>]` copies the generator skill `create-verification-skill`
  (V-1: the repo interview that writes a `verify-<app>` skill) into
  `<root>/.agents/skills/create-verification-skill/` and prints
  `installed: .agents/skills/create-verification-skill (<n> files)`, exit 0. `--root` defaults to
  the working directory; the path in the report is relative to the root either way. Missing
  parent folders are created; other skills in `.agents/skills/` stay as they are.
- The files are the regular files of the template folder
  `packages/cli/src/verify-skill/template/create-verification-skill/`, copied byte for byte:
  `SKILL.md`, `references/web.md`, `references/http.md`, `references/tty.md`, `references/mobile.md`,
  `references/no-driver.md`, `references/vue.md`, `references/python.md` and every reference file a later ticket adds there. The Vue reference
  (#832) covers Vite's preview lock and how to repair a missing dependency link or stale install
  marker with pnpm 11. The Python reference (#818), which `SKILL.md` names for a root with a
  `pyproject.toml`, covers a uv install named with its flags, a `doctor` that finds `uv` on the
  `PATH`, checks the executables `launch` runs and reads the exit of the install's `--check`
  (never modification times of `.venv`), a launch of the environment's interpreter instead of a
  syncing `uv run`, uvicorn on port 0 with one process and its ready line, and a route the server
  answers by itself (a health check) as a feature driven with `open` and a `snapshot` of the JSON
  line; `SKILL.md` sends the agent there before the install runs. Since #1172 it also covers an
  environment another tool manages: the interpreter Poetry prints with
  `poetry env info --executable`, the read-only checks `poetry check --lock` and
  `poetry sync --dry-run`, whose exit says nothing about a missing package, and the same three
  questions for PDM and pip. `references/web.md` gives the function `texts(ctx, out, role)`
  (#1172, before it #818's pattern): it returns the text of every row of a role in a snapshot,
  `""` for one without text, also for a row with a state, a name or only children, and fails the
  drive on a line it cannot read. Dotfiles and links in the template are not copied.
- The references come from two places (#879): the template folder, and the verifier packages
  the CLI bundles (`VERIFIERS` in `packages/cli/src/verify-skill/verifiers.ts`), each verifier's
  `reference` written as `references/<id>.md` in UTF-8 and counted in the `installed:` line.
  `references/next.md` comes from `@aletha/verify-next` (#880; `packages/verify-next/`, the text
  the template held before, byte for byte: #373, what differs for Next.js; #507, a state equal
  to the server's default, such as a box left unchecked after a reload, is asserted after an
  action only the browser's code answers). `references/electron.md` comes from
  `@aletha/verify-electron` (#882; `packages/verify-electron/`, the text the template held
  before, byte for byte: #374, what differs for Electron, which `launch` starts with a debugging
  port and every driver attaches to). `references/angular.md` comes from `@aletha/verify-angular`
  (#1146; `packages/verify-angular/`): it never was a template file, and holds what #820's run on
  the Angular fixture measured without one (the Node.js version the CLI accepts,
  `NG_CLI_ANALYTICS=false` for every `ng`, the repository's build and no assumed preview script,
  the configured browser output served through the runner on `127.0.0.1` at port 0 with
  JavaScript and CSS types, a read-only `doctor` that compares the oldest output with the
  sources, the Angular and TypeScript configuration, the manifest and the lockfile, and which of
  these were that fixture's). `references/spring.md` comes from `@aletha/verify-spring` (#1148;
  `packages/verify-spring/`), never a template file either: what #850's runs on the Spring Boot
  fixture measured (the JDK read from `java -version`, the wrapper's clean build, the jar on
  `127.0.0.1` at port 0, the port from Tomcat's line and readiness from the application's, a
  temp folder for the JVM, a jar compared with the sources, a route as a feature). It covers a web
  UI, not a database behind an API. `spring` is the one verifier id that is no detected stack.
  Every install gets all four, whatever the root holds: the interview picks, no option or policy
  key filters. A verifier `verifierReferences` refuses (its
  reference also a template file, listed twice, or failing the schema) is refused with one
  `verify install: <problem>; nothing written` line per problem, exit 1, after the missing
  template and before the root is checked. `aletha init` and `aletha update` read the same list
  through `generatorTemplate()`.
- `install.ts` also holds what `aletha init` and `aletha update` copy besides the generator: the
  skill `correct` (`TRACKED_SKILLS`, #1205; feature map `init`). `verify install` installs the
  generator alone.
- All or nothing: a folder, file or link of that name (also a link that does not resolve) is
  refused with
  `verify install: .agents/skills/create-verification-skill already exists; nothing written (remove it to install the generator again)`,
  exit 1, and left as it is; a copy that fails removes what it wrote and exits 1 with
  `verify install: cannot install .agents/skills/create-verification-skill: <reason>`.
- Local mode (#927): without `--root`, in a work tree whose state root is its local folder
  (`docs/architecture/local-mode.md`), the generator goes to
  `<local folder>/.agents/skills/create-verification-skill/`, and `installed:` and the refusal of
  an existing folder name it by its absolute path; the work tree stays unchanged. `--root`, and a
  work tree that holds `.aletha/policy.json`, behave as before.
- The generator's `SKILL.md` has a section `Local mode` (#927): when `aletha local path` exits 0
  the skill folder is the one `aletha verify new` prints, nothing is committed (step 4.6 and the
  `.gitignore` change are skipped), and `covers` globs stay paths of the work tree.
- A root that is missing or cannot be inspected is refused with
  `verify install: --root <dir>: no such folder`. A file gives `…: not a folder`; a link to a
  folder is accepted as the root, unlike a link at the destination.
- The template is read next to the module's source. A build that does not carry it (the bundle
  under `tools/vendor/`, until #30 ships it) refuses with
  `verify install: no template at <path>: this build of aletha does not carry the generator skill; run aletha from its sources`.
- The installed skill passes `aletha skills lint` and Stage 0's `gate:skills`: frontmatter `name`
  equal to the folder, a one-line `description` with `Use when`, a body under 500 lines.
- The generator's text: `SKILL.md` has five steps (interview the repo, generate with
  `aletha verify new`, seed three to five features, prove with `verify lint`, `verify doctor`,
  `verify drive <feature> --record` and `verify lint --require-verified`, hand over) and sends
  the agent to its references by rule: `references/web.md` for what `aletha drive web` drives,
  since #1230 `references/http.md` for an HTTP API (journeys of a caller, the database read with
  `drive db` after each write, a rejecting case that stores nothing) and `references/tty.md` for a
  command line or terminal UI (`url: null`, standard output and error told apart without a terminal,
  waiting on the screen), and since #1237 `references/mobile.md` for an Android app (the emulator is a
  person's, whole screens compared, targets by text),
  `references/no-driver.md` for a surface without a driver, `references/<framework>.md` when the
  folder holds one, and without one for a desktop app's framework to `references/no-driver.md`.
  A new map is written with `status: draft`; the text never tells the agent to write
  `status: verified` or to change `status` afterwards: `drive --record` does. Since the first
  real run (#372) the text also says which name `<app>` is (the one users know, without
  organisation and framework), that `SKILL.md` must be complete before the first drive and is
  corrected after it, that `ctx.fail` does not return, that the driver asserts every bullet under
  `Sub-features`, each as a state its own action produced and not one already on screen before it
  (#506), unless the promise is that the state survives the action, as after a reload (#507),
  that a journey the driver cannot finish fails with its reason and stays a
  draft instead of being cut down, and that the repository's formatter runs over the skill
  folder before a run is recorded. `references/web.md` names the session
  (`verify-<app>-<feature>-<8 hex>` of the skill folder and root, so two drives of one feature
  from one folder never run at once, #514), the thirteen
  actions with `reload`, `style <target> <property>`, `perf start`, `perf stop` and `metrics`
  among them (#495: what a reload keeps and that `press F5` and a second `open` are none, that
  `style` prints a computed value and is read from the element the app's CSS rule names, `--`
  before a custom property, new refs after a reload; #504: that `metrics` collects garbage first
  and prints eight `<Name> <n>` lines, that `--max` fails the call over budget and refuses a
  budget for `JSHeapTotalSize`, that the driver's own first action with a
  target adds listeners, that a budget comes from a map and never a duration, where a perf trace
  lands, that a second `perf start` is refused and that a driver reads nothing out of the trace)
  and what stays out of a driver's reach (layout, timings, what is no computed value of one
  element and no counter), what a snapshot puts in quotes, that it trims and collapses blanks,
  where it prints a state and the text of a form field, how a driver compares lines read from a
  call's `out`, where the session's output directory lies and the files a session leaves in it
  (#506: `cli.config.json` among them),
  and that `video chapter` logs one console error under a Content-Security-Policy without inline
  styles. `references/electron.md` points there and names `reload`, `style`, `perf` and
  `metrics` among the actions measured on an attached app (#504: a reload keeps the window and
  the process, `style` reads the colour from `html`). #520 adds what the cold runs of #516 to
  #518 guessed: exploring through the runner instead of a start by hand, what `reload` waits
  for, the organisation's name in `<app>`, the build inputs `doctor` compares, how `ctx.start`
  matches `ready`, what `aletha evidence run` needs, that nothing removes evidence, the `pgrep`
  check after a drive, how pnpm passes `--`, and what step 4.6 commits. Since #523 the `Cleanup`
  bullet of `references/web.md` says the browser session is closed however a drive ends (by
  `aletha verify cleanup` after a `kill -9`), and the generator's `Cleanup` bullet names the
  session among what `aletha verify cleanup` handles. Since #766 the generator's `Evidence`
  bullet and the `## Evidence` section of `references/web.md` name the pair
  `aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`, then
  `aletha evidence artifacts P1`, with fixed `--name`s.

## How to get to it (user POV)

In the repository that should get a verify skill: `aletha verify install`, then ask the coding
harness to use the skill `create-verification-skill`. During development the command is
`node packages/cli/src/bin.ts verify install --root <dir>`. A user sees the `installed:` line and
the new folder, or one `verify install:` line naming why nothing was written.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs verify-install`. It installs into a temp
copy of `fixtures/verify-skill/app/` from inside it and asserts the exact `installed:` line with
the count of the template's files and the bundled verifiers' references (`VERIFIERS`, imported
from `packages/cli/src/verify-skill/verifiers.ts`), that the installed files are exactly those,
byte for byte (a reference equal to its `reference` text in UTF-8), and that every `references/`
file `SKILL.md` names by its file name is among them. It
installs again with `--root app` from the parent folder and checks the files landed under the
root. In the first copy it replaces the installed `SKILL.md`, installs again and asserts the
exact refusal, the replaced file untouched and no file added; a root `nope` and a root that is a
file are refused with their lines. Last, a fresh install passes `aletha skills lint` with
`skills ok: 1 skill(s)`, and the same folder renamed to `generator` is refused naming the folder:
the lint reads the installed skill.

## Gotchas

- The file count in the `installed:` line grows with every reference file a ticket adds to the
  template or a verifier added to `VERIFIERS`; the drive and the tests take the count from the
  template folder and `VERIFIERS`, so they need no edit then. This map covers the template, so
  such a change means driving this feature again.
- The template is Markdown under `packages/`, not a skill of this repo: `gate:skills` and
  `aletha skills lint` do not see it until it is installed, so the drive and the ticket's proofs
  lint an installed copy. Prettier formats it like every other Markdown file, code blocks
  included.
- The template must hold nothing with a code extension: `gate:dead-code` judges every `.js`,
  `.mjs` and `.ts` file under `packages/` as a module no entry point reaches.
- The template's `SKILL.md` names `references/<framework>.md` only as a rule. A reference file
  named there by its file name must exist in the template; the drive checks that.
- From the promoted bundle the command refuses (no template beside the bundle); the drive runs
  the CLI from sources.
- A copy that fails halfway is covered by a unit test that makes a template file unreadable; it
  is skipped when run as the superuser, who can read every file.
