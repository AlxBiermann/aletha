# Verify skill (V-1)

V-1 asks for a repo interview that writes a `verify-<app>` skill: Launch, Doctor, Drive, Evidence,
Cleanup, Helpers and a seed feature map (PRD J1 steps 3 and 4). Trellis has no model of its own
(`principles.md`, 1), so the work is split (#14):

- **Judgment in a skill.** The interview is the skill `create-verification-skill`, which the user's
  harness runs (#371). It starts from a skeleton that `trellis verify new <app>` writes (#351).
- **Checks in the CLI.** Everything about the generated folder that can be checked without a model
  is CLI code in `packages/cli/src/verify-skill/` (command `trellis verify`), with the rules as
  pure functions in `packages/core/src/verify-skill.ts`. The CLI module is not
  `packages/cli/src/verify/`: that folder is the web driver, covered whole by the `drive-web` map.

## The contract

A skill folder, in a user's repo `.agents/skills/verify-<app>/`, holds:

| Path                 | Rule                                                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SKILL.md`           | Frontmatter `name` equal to the folder name, matching `^verify-[a-z0-9]+(-[a-z0-9]+)*$`; `description` of 1 to 1024 characters containing `Use when`. Body H2s exactly `Launch`, `Doctor`, `Drive`, `Evidence`, `Cleanup`, `Helpers`, in order, none empty. |
| `app.mjs`            | A regular file exporting `doctor(ctx)` and `launch(ctx)` (`trellis verify doctor` checks the exports).                                                                                                                                                      |
| `features/README.md` | The feature-map format and "Adding a feature"; no list of the features (no table line, no line naming a map file): the folder is the list (#294, #351).                                                                                                     |
| `features/<id>.md`   | At least one; `<id>` kebab-case; each valid by the feature-map rules of `trellis map lint`. Other files in `features/` are allowed (the run record of #370).                                                                                                |
| `drivers/<id>.mjs`   | Exactly one regular file per map, nothing else in `drivers/` (dotfiles aside).                                                                                                                                                                              |

No placeholder outside code in `SKILL.md` or a map (`TODO`, `TBD`, angle-bracket markers). Nothing
in the folder, at any depth and in any case, carries a name this repo's policy protects wherever it
is (`scripts/`, `AGENTS.md`, `CLAUDE.md`, lockfiles and pnpm config, `tsconfig*.json`,
`eslint.config.*`, `.gitattributes`, `CODEOWNERS`) or `package.json`: in a repo Trellis guards, a
generated skill holding one would send every PR that touches it to a human. Other folders, such as
`references/`, are free. The frontmatter is read with the feature map's YAML subset: scalars,
lists, `>` and `|` block scalars, and one level of nested maps.

## `trellis verify lint <skill-dir>`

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
`trellis map lint`), map and driver pairs, the README rule, protected names. `SKILL.md` and the maps
share one implementation: `lintMarkdownContract` in `core/src/feature-map.ts` takes a frontmatter
schema, the required sections and the file kind. A path that is no folder with a `SKILL.md` is
refused with one line `verify lint: cannot read <dir>: <reason>`.

## `trellis verify doctor|list|drive <feature>`: the runner

The CLI runs a skill; a generated skill has no runner of its own and never prints its own verdict.
Each command takes `--skill <dir>` (default: the only `<root>/.agents/skills/verify-*/` folder;
none or several are refused naming `--skill`) and `--root <dir>` (the app's repository, default
the working directory), both explicit paths, so a skill outside the current repository runs too.
`resolveTarget` (`cli/src/verify-skill/target.ts`) loads the skill with `loadVerifySkill`, the
function `verify lint` uses, and refuses a skill with findings (a symlink out of the folder among
them) naming `trellis verify lint <dir>`. `list` prints `<id>\t<status>` per map, sorted by id;
the status comes with the lint's features.

`doctor` and `drive` start the CLI itself again (`process.execPath` with `process.argv[1]`, so it
works from sources and from the bundle) as the hidden `trellis verify host`: a child process that
leads its own process group, runs with a minimal environment and gets the run (skill and root as
real paths, the feature, the session, the drivers) as its first IPC message. Variables that pass:
`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TZ`, `TERM`, `LANG`, `LC_*`, `CI`,
`XDG_*_HOME`, `PNPM_HOME`, `COREPACK_HOME`, `NODE_COMPILE_CACHE`, `PLAYWRIGHT_BROWSERS_PATH`,
`TRELLIS_PLAYWRIGHT`, plus `NO_COLOR=1` and `FORCE_COLOR=0`; no token (`GH_TOKEN`, `GITHUB_TOKEN`
and the enterprise names the proof environment drops) and no other `TRELLIS_*` or `GIT_*`.

The child imports `app.mjs` and every driver and runs the steps, reporting each step's begin and
end; it forwards every `ctx` call to the CLI process, which executes it. The contract the skill
sees:

- `app.mjs`: `doctor(ctx)` (reads only; fails with `ctx.fail("<what is missing>; <fix>")`) and
  `launch(ctx)`, resolving to `{ url, stop }`; `stop()` stops only what `launch` started.
- `drivers/<id>.mjs`: `export default async function drive(ctx, app)`, `app` being what `launch`
  resolved to. It passes by resolving; it fails by throwing, by `ctx.fail`, or by a failed
  `expect`.
- `ctx`: `root`, `skill`, `feature`, `session` (`<skill name>-<feature>`, stable across runs),
  `fail(message)` (throws), `tempDir()` (a promise of a `trellis-verify-*` dir with the owner
  marker `.trellis-verify-pid`, removed at the run's end), `trellis(args, expect)` (the CLI that
  runs the runner) and `run(command, args, expect)`. Both run in the app's root in a process group
  of their own and resolve to `{ code, out }`; `expect` is `{ label?, exit? (0), includes?,
excludes? }`. Each prints a transcript block (`## <label>`, `$ <command>`, the output, `exit <n>`)
  with the launched URL shown as `<url>`.

Steps: `doctor` (exports first, each missing one reported with its fix, then `doctor(ctx)`), and
for a drive `launch`, the feature id and `stop` (whenever `launch` resolved to something with a
`stop`). After the child ended the CLI kills the rest of its group, closes the browser session
`<skill>-<feature>` with `trellis drive web close` once the run got to `launch` (a session that is
not open is no error; a failed close fails the step `stop` when the run called `drive web` through
`ctx.trellis`, and is only shown otherwise, so a skill without Playwright needs none), and removes
the temp dirs; the session's output directory stays as the evidence. `--timeout <seconds>`
(default 300) bounds the whole run with an `AbortSignal.timeout`, no timer of its own: at the
budget every group is killed and the run fails with `✖ timeout: no verdict after <s> s`. SIGINT,
SIGTERM and SIGHUP kill the groups and remove the temp dirs before the signal is raised again; the
browser session is not closed then and ends with Playwright's idle timeout of 15 minutes.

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
with `verify doctor ok: <name> (<n> feature(s))` or `verify doctor failed: <name>`.

The child runs the skill's code in its own process, so this guards against output and mistakes,
not against code that sets out to defeat the runner: `process.send` and `process._send` are
deleted before the skill's code loads, but code digging into Node internals could forge its step
reports, though no failure the CLI recorded can be taken back. The group runner (`process.ts`: group kill, budget,
signal handlers) is the third copy of the mechanism of `gate/run-exec.ts` and
`correct/propose-run.ts`, whose shared module is #332.

## What the later tickets build on

- `loadVerifySkill(dir)` in `cli/src/verify-skill/lint.ts` is the entry for every `trellis verify`
  command that needs a valid skill; `resolveTarget` adds the default skill and the refusal.
- #369 (`ctx.start`, `verify cleanup`): a started process registers its group in `RunResources`
  (`process.ts`), which the budget, the signal handlers and the run's end kill; the temp dirs carry
  the owner marker; `--timeout` and its failure line exist already.
- #370 (run records): `runVerify` (`run.ts`) returns the run's `VerifyRunResult` (skill, feature,
  session, verdict) before `printVerdict` prints it; a `--record` writes from a passing one. The
  run record and the rule that `status: verified` needs it go into `core/src/verify-skill.ts` and
  this lint; the record files in `features/` are already allowed.
- Each subcommand is its own `Command` in its own file of the module, added in
  `cli/src/verify-skill/index.ts`, so `program.ts` keeps one line for `verify`.

This repo's own `verify-trellis` skill predates the contract (a runner under `scripts/`, no
`app.mjs`) and does not pass `verify lint`; its layout is described in its `SKILL.md`.
