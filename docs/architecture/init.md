# `aletha init` (J1)

J1 step 1 of the PRD: the tech lead runs `aletha init` in a repository, and Aletha recognises stack,
package manager, harness and CI; step 2: it puts the skills, the hooks and the first policy there.
`init` has no model and installs nothing: it never changes a manifest or a lockfile (#24).

## What it is made of

- **Detection** (#461): `detectRepo` in `packages/core/src/init-detect.ts` decides what the
  repository is from facts the caller read at its root; `packages/cli/src/init/detect.ts` reads
  them; `aletha init detect` prints the result. "Detection" below describes it.
- **Planners in core**: one pure function per file `init` writes, each returning the file's content
  from plain values and reading and writing nothing: the stop-hook file of each harness
  (`planStopHook`, #462, [init-hooks.md](init-hooks.md)), the first `.aletha/policy.json`
  (`initialPolicy`, #463, [init-policy.md](init-policy.md)), the first `.aletha/gate.json` with the
  guardrail presets in baseline mode (`initialGateConfig`, `ratchetEslintConfig`, #464,
  [init-gate.md](init-gate.md)), the gate workflow (`renderGateWorkflow`, #466,
  [gate-workflow.md](gate-workflow.md)), and the record of what was written,
  `.aletha/installed.json` (`parseInstalled`, `renderInstalled`, `fileState`, #739,
  [init-installed.md](init-installed.md)), and the pull-request template
  (`renderPullRequestTemplate`, #1203).
- **The wiring** (#468): `aletha init` itself, in `packages/cli/src/init/setup/`. It is the only
  part that writes: it detects, plans every path before it writes the first, and never overwrites
  what a repository already has. "The wiring" below describes it.

The CLI module is `packages/cli/src/init/`, reached through its `index.ts` (`initCommand()`); each
part keeps its own files there and its own module `init-*.ts` in core, so the parts change no file
in common.

## The wiring: `aletha init`

`aletha init [--root <dir>] [--harness <names>] [--repo <owner>/<repo>] [--cli <command line>]`.
`runInit` (`setup/run.ts`) goes through four steps and stops at the first that has a problem:

1. **Detect** (`readRepoFacts`, `detectRepo`). A problem is printed as `init: <problem>`, exit 1.
   Otherwise the six lines of `init detect` are printed first, on every root. On a folder with no
   manifest at all the detection's `NO_MANIFEST_PROBLEM` is printed as it is: it names every
   manifest `init` sets up a root by.
2. **Inputs** (`setup/inputs.ts`). Harnesses: `--harness` (comma-separated names of
   `STOP_HOOK_HARNESSES`), else the detected ones; none is allowed. `cli`, written into every file
   that calls the CLI: `--cli`, else `<exec> aletha` of the detected manager (`pnpm exec aletha`,
   `npx aletha`); on a root without `package.json` (one that `init detect` knows by a build tool),
   where no manifest pins a version of `aletha`, the running CLI pins its own npm release,
   `npx --yes aletha@<version>` (#679, #777). `<version>` is the `version` of
   `packages/cli/package.json`, read through a JSON import, so the bundle carries it inlined
   ([release.md](release.md)); `aletha update` without `--cli` and without a recorded `inputs.cli`
   falls back to it as well, and moves a recorded older pin to it (#779; "`aletha update`"
   below). `repo`: `--repo`, else the GitHub repository the remote `origin` names (https and ssh
   forms), read only when the root is the top folder of a git work tree, so the remote of
   a repository that merely contains the root is not taken. On a root with `package.json` the
   script prefix, the ESLint command (`<exec> eslint`) and the install command come from
   `PACKAGE_MANAGERS`, the presets from `presetsForStacks`; on every root the build tools' gate rows
   (`buildChecks`) come from the `check` of each detected build tool (`BUILD_TOOLS` below).
   Refused: an unknown harness name, a `--cli` that is blank or holds a control character or a line
   or paragraph separator (`isCliLine`), a `--repo` that is not `<owner>/<repo>` or has a `.` or
   `..` part (`isRepoName`; [init-installed.md](init-installed.md)), and no `--cli` on a root
   without `package.json` when the running version is no npm release: only a plain
   `<major>.<minor>.<patch>` (the form `tools/ci/release-version.mjs` lets the release workflow
   publish) other than `0.0.0` is pinned, so `0.0.0`, a prerelease and build metadata are refused:
   `init: --cli: no package.json here pins aletha, and this aletha (<version>) is no npm release to pin: pass the command line that runs it, such as --cli "npx --yes aletha@<release>"`.
   Each refusal is printed as `init: <problem>`, then `init: nothing was written`, exit 1.
3. **Plan** (`setup/plan.ts`, `planInit`). Every path below is planned from what is there now; the
   plan holds one action per path (`created`, `updated` or `kept`) or the path's problems.
   Planning reads and writes nothing but the entries it plans. What a templated path renders,
   independent of what is there, and the merge of a hook file come from `setup/render.ts`, which
   `aletha update` uses too.
4. **Write** (`setup/apply.ts`), only when the whole plan has no problem. With one problem
   anywhere, every problem is printed as `init: <path>: <problem and fix>`, then
   `init: nothing was written`, exit 1.

There is no `--dry-run`: the report is the plan. Each planned path appears exactly once, as
`created: <path>`, `updated: <path>`, `kept: <path>`, or as a refusal line.

### The paths, in the order of the report

| Path                                                                                   | Content                                                                                                                                                                                    | When something is there                                                                                                                 |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `.agents/skills/correct`                                                               | the correction skill, copied by `installSkill` (#1205)                                                                                                                                     | a folder is kept; a file or a link is refused                                                                                           |
| `.agents/skills/create-verification-skill`                                             | the generator skill, copied by `installSkill` (#371)                                                                                                                                       | a folder is kept; a file or a link is refused                                                                                           |
| `.claude/skills` (only with `claude`)                                                  | a symlink to `../.agents/skills`                                                                                                                                                           | that link is kept; a folder of the repository's own is kept and becomes a next step; a link to anywhere else and a file are refused     |
| each harness's stop-hook file                                                          | `planStopHook` with the file's present text                                                                                                                                                | merged: `updated` when the text changes, `kept` when not; a file `planStopHook` cannot merge is refused with its line                   |
| `.aletha/policy.json`                                                                  | `initialPolicy({ repo })`, two-space JSON                                                                                                                                                  | kept when `parsePolicy` accepts it; refused, one line per key, when it is not JSON or the reader refuses it                             |
| `.aletha/gate.json`                                                                    | `initialGateConfig`, two-space JSON                                                                                                                                                        | kept when `parseGateConfig` accepts it; refused otherwise                                                                               |
| `.aletha/corrections.jsonl`                                                            | empty                                                                                                                                                                                      | kept                                                                                                                                    |
| `eslint.config.ratchet.mjs` (only with `package.json`)                                 | `ratchetEslintConfig` with the plugin `eslint-plugin-aletha`                                                                                                                               | kept: [init-gate.md](init-gate.md) tells an adopter to edit it by hand                                                                  |
| `.aletha/ratchet/dependency-cruiser.cjs` (only for an Electron layout `init` can tell) | `electronBoundariesConfig`: the process boundaries ([init-gate.md](init-gate.md#electrons-process-boundaries))                                                                             | kept                                                                                                                                    |
| `.github/workflows/aletha.yml` (only with CI `github-actions`)                         | `renderGateWorkflow({ cli, install, browsers, buildTools, rootEntries })`                                                                                                                  | kept                                                                                                                                    |
| `.github/pull_request_template.md` (not with CI `gitlab-ci`)                           | `renderPullRequestTemplate({ cli })`: goal, proof, protected paths, where to look first (#1203)                                                                                            | kept, and so is a template at any other place GitHub reads (the root, `docs/`, a `PULL_REQUEST_TEMPLATE/` folder); then none is created |
| `AGENTS.md`                                                                            | at most 60 lines, built in `setup/agents-text.ts`: the gate, the enforcement table with the rows that are there ([correction-loop.md](correction-loop.md)), and how to work with the rules | never touched, a link too; unless the file already names `<cli> gate run`, the text to add is printed as a next step                    |
| `.gitignore`                                                                           | the line `.aletha/.cache/`                                                                                                                                                                 | `updated` with the line appended, or `kept` when a line already ignores the cache folder                                                |
| `.aletha/installed.json`                                                               | `renderInstalled`: what this run created from a template (#743)                                                                                                                            | `updated` when the run adds an entry or a harness, `kept` when not; refused when it is not JSON or `readInstalled` refuses it           |

A valid existing file is kept so that a second run changes nothing and a later run
(`init --harness cursor`) works on a repository whose owner has edited the policy since. A file the
product's own reader refuses stops the run instead: a repository whose policy or gate config the
gate refuses is not set up, and `init` would otherwise report success on it. The repository name is
needed only when the policy file has to be written; then a run without `--repo` and without a
GitHub remote is refused with `init: .aletha/policy.json: … pass --repo <owner>/<repo>`.

`.aletha/installed.json` is planned last, from the plan before it, so its text is known before the
first write ([init-installed.md](init-installed.md); `setup/installed.ts`). Its `inputs` are the
run's `cli`, the harnesses of an existing manifest together with this run's (`init --harness
cursor` on a repository set up for `claude` records both), and the `repo` the run resolved, else
the recorded one. Its `files` keep every earlier entry and add `{written: h, rendered: h}` (`h` =
`sha256:` and the hex SHA-256 of the bytes, hashed with `node:crypto`) for each path of the
templated kind the run creates: each file of the generator skill
(`.agents/skills/create-verification-skill/<file>`, read through `skillTemplate`, the files
`installSkill` writes) and of the skill `correct`, `.aletha/policy.json`, `.aletha/gate.json`,
`eslint.config.ratchet.mjs`, `.aletha/ratchet/dependency-cruiser.cjs`,
`.github/workflows/aletha.yml`, `.github/pull_request_template.md` and `AGENTS.md`. A kept file gets no
entry, so a repository set up before #743 gets a manifest with its inputs and no file entries on
its next run. Not recorded: the hook files (every run merges them again), `.claude/skills`,
`.aletha/corrections.jsonl` and `.gitignore` (no template). The text carries no time stamp, so a
second run renders the same bytes and reports `kept`. A manifest that is not JSON or that
`readInstalled` refuses stops the run like a refused policy:
`init: .aletha/installed.json: <issue>; correct the file or move it away, then run again`. The
initial policy does not protect it: it decides only what `aletha update` overwrites, and every
file it names that matters is protected itself. A run that stops partway (`init: stopped after
<n> of <m> paths`) writes no manifest, so the templated files it created stay without an entry:
the next run keeps them and records none; only `update`'s adoption of a file that equals the
current rendering (#745) records them later.

`install` in the workflow is the manager's install command from `PACKAGE_MANAGERS`; for pnpm and
Yarn it is prefixed with `corepack enable && `, since the runner image has neither, and a
`packageManager` field that names Yarn 1 gets `yarn install --frozen-lockfile --ignore-scripts`.
`buildTools` are the detected build tools without those whose lockfile has a rival (the stale
lockfile's install would fail the judge before the gate, as they get no gate row), and `rootEntries` the
names the detection read at the root, so the workflow's judge sets up each build tool's toolchain
after Node and fetches its dependencies in `pr/` after the npm installs, exactly as
`gate workflow --root .` renders it ([gate-workflow.md](gate-workflow.md)). A root without build
tools gets the same bytes as without these two inputs.

A root without `package.json` is planned the same way, with its pinned or given `cli`, except: `.aletha/gate.json`
holds the build tools' rows and the built-ins, no script rows and no `ratchet` row
(`initialGateConfig` without `scripts` and `eslint`); there is no `eslint.config.ratchet.mjs`; the
workflow has no npm install step, only the build tools' toolchain steps; the hook files get the
stop hook only, since no gate row has an `edit` command for an edit hook to
run, and each `hooks:` line says `no edit hook: no row of the gate takes edited files`; and the
`AGENTS.md` text leaves out the rules about the ratchet's baseline. On a root with `package.json`
these rules name `ratchetCommands`' `update`, which lowers the baseline, and its `admit`, with the
rule that the gate accepts admitted counts only in a change to `eslint.config.ratchet.mjs`, the
root `package.json` or its pnpm, npm, Yarn or Bun lockfile, protected paths the code owner merges
(#795).

### Writes stay below the root

`setup/files.ts` is the only code that touches the file system for the plan.

- A planned path is a fixed name from a planner or this module; nothing read from a repository's
  files becomes a path. A path that is absolute or holds `..` is refused anyway.
- Every folder on the way to a planned path must be a real folder. A symlink there (`.claude`,
  `.aletha`, `.agents`, `.agents/skills`, `.omp`, …) is refused, wherever it points, so nothing
  lands outside the root; so is a file where a folder is needed.
- The last segment is read with `lstat`. A symlink in place of a file is refused and not read; an
  existing file is opened with `O_NOFOLLOW`. A link target is printed through `onOneLine`.
- A new file is created with the flag `wx` and the link with `symlink`, which both fail when
  anything is at the path; an existing file is replaced through `O_NOFOLLOW`. So an entry that
  appears between planning and writing is never overwritten or written through.
- A symlinked `.github` shows no CI to the detection (it follows no link), so no workflow and no
  pull-request template is planned behind it.

A write that fails after others succeeded cannot be undone by the plan: the run prints the
`created:` and `updated:` lines of what it wrote, then `init: <path>: could not be written (…)` and
`init: stopped after <n> of <m> paths`, exit 1. Running again after the fix completes the rest,
since what was written is then kept. The generator skill is written first, so a build without the
template (the vendored bundle, #30) stops before anything else is written, with the refusal of
`verify install`. When the generator folder is already there the template is not needed.

### Skills folders per harness

`init` puts skills under `.agents/skills/` and links a harness's own folder only when its
documentation does not list `.agents/skills/` (checked 2026-11-25):

| Harness     | Reads project skills from                                                                                                            | Link written     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| Claude Code | `.claude/skills` only                                                                                                                | `.claude/skills` |
| Cursor      | `.agents/skills/` itself (https://cursor.com/docs/skills)                                                                            | none             |
| Codex       | `.agents/skills` from the working directory up to the repository root (https://developers.openai.com/codex/skills, "Build skills")   | none             |
| omp         | `.agents/skills` (provider `agents`) and `.claude/skills` (provider `claude`); an identical duplicate is dropped (`omp://skills.md`) | none             |

This differs from the PRD's wording ("verlinkt sie für Claude Code und Cursor"): Cursor needs no
link.

### The next steps

After `init: <a> created, <b> updated, <c> kept` comes `next:` and numbered steps
(`setup/steps.ts`), each with its real command, left out when it no longer applies:

1. Without `.aletha/baseline.json`, on a root with `package.json`: install `eslint`,
   `eslint-plugin-aletha` (and `typescript-eslint` for TypeScript, `dependency-cruiser` for an
   Electron app), before them `aletha` itself when the CLI runs as `<exec> aletha` and the manifest
   does not name it (#1273), then `ratchetCommands(…).init`. An Electron app whose layout `init`
   cannot tell: the `gate boundaries` command and the row to add.
2. Run the `create-verification-skill` skill in the harness, then
   `<cli> verify lint .agents/skills/verify-<app> --require-verified`; with a `verify-*` folder
   there, only the lint with its name.
3. With no harness wired: `<cli> init --harness <name>`.
4. With GitHub Actions: make the three check runs and the job `aletha/judge` required in the branch ruleset
   once the workflow is on the default branch (#1200): the job is what fails when no verdict was
   published. Without: `<cli> gate workflow --cli … --install … --root .` (no
   `--install` on a root without `package.json`, no `--root` on a root without build tools), whose
   output belongs in `.github/workflows/aletha.yml`: the text `init` writes with GitHub Actions.
   With GitHub Actions and without `.github/workflows/aletha-metrics.yml` also
   `<cli> metrics workflow --cli … --install …`, the daily metrics run ([metrics-daily-run.md](metrics-daily-run.md#the-run-of-another-repository)),
   which `init` does not write.
5. A kept `AGENTS.md` that does not name the gate: the text to add. A kept `.claude/skills`
   folder: the `ln -s` of each installed skill into it. A gate config without a check in one of the
   three groups: the row to add, one step per group ([init-gate.md](init-gate.md)). An `AGENTS.md`
   with the enforcement table and no check that keeps it: the row `rule-table`. A pull-request
   template of the repository's own that does not name `evidence summary`: the lines to add.
6. When something was written: `git add <the written paths> && git commit`.
7. `<cli> gate run`, saying which rows stay red until the steps above are done: `ratchet`,
   `feature-map` and `map-drift`, or without `package.json` only `feature-map` and `map-drift`.

On a root without `package.json` no step and no line of the `AGENTS.md` text names ESLint, the
plugin or the ratchet's baseline.

### What `init` leaves to the user

- Installing anything: ESLint, the plugin, the CLI itself. `init` changes no manifest and no
  lockfile. That the packages can be installed from npm is the publishable build's job (#30).
- On a root without `package.json`: Node 24 locally and in CI for the pinned
  `npx --yes aletha@<version>`, or another command line through `--cli`.
- Refreshing a workflow written before `init` passed the build tools: a second run keeps the
  existing `.github/workflows/aletha.yml` and reports `kept`; `aletha update` replaces it when
  nobody changed it since it was written, and shows the difference when somebody did.
- The first baseline, the `verify-<app>` skill, the commit, and the ruleset that makes the check
  runs required.
- The policy's later decisions: code owner, agent paths, identity, tracker, auto-merge
  ([init-policy.md](init-policy.md)).
- `aletha level` after `init` and before those steps: the repository has a gate config, a policy
  and stop hooks, but no baseline, no verify skill with a recorded run and no evidence, so it is
  at the lowest level. What `level` reads from the repository's files is #485 and #486.

### Not covered

- A race between planning and writing on a folder of the path: the folders are checked while
  planning, and `mkdir` follows a link that replaces one afterwards. Only the last segment is
  protected at write time.
- A `--cli` that holds a backtick breaks the code spans of the written `AGENTS.md`; it is not
  refused.
- No test runs `init` from the vendored bundle; the refusal there is `installSkill`'s (#371).
- `.gitignore` is kept when one of its lines is the cache folder's pattern; a later line that
  re-includes the folder (`!.aletha/.cache/`) is not seen.
- The remote is read from the repository's own config (`remote.origin.url`), so a rewrite in the
  user's git config (`url.<base>.insteadOf`) does not apply. The parser is core's `githubRepo`.
- An entry `init` may not read (`EACCES`) is a refusal of its path, `cannot be read (<code>)`, like
  any other; a `verify-*` folder is named in the next steps only when its name is a skill name
  (lower-case letters, digits and hyphens), so no other text of a folder name is printed.

Tests: `packages/cli/src/init/setup/run.test.ts` (what is written, merged, kept and printed) and
`refusals.test.ts` (all or nothing, symlinks, exclusive writes). Feature map: `init`.

## `init --local`

`aletha init --local [--root <dir>] [--base <ref>] [--cli <command line>] [--harness <names>]` (#930, #931) sets a
repository up in its local folder ([local-mode.md](local-mode.md)) and changes nothing in the
repository: its work tree and `.git/config` stay byte for byte as they were. The code is
`packages/cli/src/init/local/` (`runInitLocal`); the planners are core's `localPolicy` and
`localGateConfig` in `packages/core/src/init-local.ts`.

1. **Detect** as `init` does; the six detection lines come first.
2. **Refuse before anything is written**, each as `init: <problem>`, then
   `init: nothing was written`, exit 1, `ALETHA_HOME` not created: a work tree that holds
   `.aletha/policy.json` (it keeps its Aletha files in its work tree); `--repo`; a `--harness`
   name outside `STOP_HOOK_HARNESSES`;
   a `--cli` `isCliLine` refuses; a `--root` that is not the top folder of a git work tree (the
   key needs the git common dir); a relative `ALETHA_HOME`, or one that puts the local folder inside
   the work tree; a `--base` that is no full ref name;
   a detached `HEAD` without `origin/HEAD`, naming `--base`. `--base` without `--local` is
   refused too.
3. **Inputs.** `cli`: `--cli`, else `aletha`: the manifest is not changed, so no package-manager
   prefix can be assumed and the CLI is a global install. `base`: `--base`, else the ref the local
   symbolic ref `refs/remotes/origin/HEAD` points to when it resolves to a commit, else
   `refs/heads/<current branch>`. No network call.
4. **Plan, then write** with the planners of `setup/plan.ts` (`planSkill`, `planFile`,
   `readerRefusals`) and `setup/apply.ts`, the local folder as root: nothing is overwritten, no
   symlink on the way, exclusive creation. A refused path is printed with its absolute path. The
   local folder (and `ALETHA_HOME`) is created only when the plan has no problem. The user-level
   files of each wired harness (its hooks file and the pointer skill `aletha-local`, #931,
   [local-mode.md](local-mode.md#user-level-files-931)) are planned with the rest and written after
   the local folder; one refusal among them and nothing is written anywhere.
5. **Report**: `local folder: <absolute path>`, the paths relative to it, then the user-level
   paths as absolute paths, one `hooks:` line per wired harness, `init: <a> created, <u> updated,
<c> kept`, `next:` with the hook command lines of each harness that was not wired
   (`<cli> hook stop --harness <name> --local` and `<cli> hook edit --harness <name> --local`), the
   sandbox settings and Codex's trust step of a wired one, the generator
   skill at its absolute path with `verify lint` on the local folder's `verify-<app>`, and
   `<cli> gate run`. A second run reports `0 created`.

| Path in the local folder                   | Content                                                                                                                                         | When something is there                                   |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `.agents/skills/correct`                   | the correction skill (#1205)                                                                                                                    | a folder is kept; a file or a link is refused             |
| `.agents/skills/create-verification-skill` | the generator skill (`installSkill`)                                                                                                            | a folder is kept; a file or a link is refused             |
| `.agents/skills/groom-task`                | slice a requirement into Ready tasks                                                                                                            | a folder is kept; a file or a link is refused             |
| `.agents/skills/work-task`                 | work one task with its feature, bugfix or chore playbook                                                                                        | a folder is kept; a file or a link is refused             |
| `.aletha/policy.json`                      | `localPolicy({ base })`: `tracker.adapter` `local`, no `board`, `base`, `initialPolicy`'s branch prefix, WIP 1, protected paths, auto-merge off | kept when `parsePolicy` accepts it; refused otherwise     |
| `.aletha/gate.json`                        | `localGateConfig`: the `lint`, `typecheck` and `test` script rows, then `skills`, `corrections`, `feature-map`, `evidence`                      | kept when `parseGateConfig` accepts it; refused otherwise |
| `.aletha/corrections.jsonl`                | empty                                                                                                                                           | kept                                                      |

It writes no hook file into the repository, no `.claude/skills` link, no `AGENTS.md`, no `.gitignore` line, no ESLint
config, no workflow and no `.aletha/installed.json`: `aletha update` does not know a local folder.
No `ratchet` row (its ESLint config and plugin need the manifest), no build tool rows and no
`map-drift` row (the maps are not in git).

Tests: `packages/cli/src/init/local/local.test.ts`, `user.test.ts` (the user-level files) and `packages/core/src/init-local.test.ts`.
Feature map: `init-local`.

## `aletha update`

`aletha update [--check] [--root <dir>] [--harness <names>] [--repo <owner>/<repo>] [--cli <command line>]`
(#744 and #745, from #581) compares, per file `init` writes from a template, what is there with
what the installed Aletha renders now. With `--check` it writes nothing, so a repository can run
it as a gate row or a CI step; without it, it brings the files up to date (see "Writing" below).
It lives in `packages/cli/src/init/update/` (`plan.ts` reads and renders, `run.ts` reports,
`write.ts` writes), inside the `init` module, and renders through `setup/render.ts`, `init`'s own
renderers.

What it reads:

- `.aletha/installed.json` through `readInstalled`. A manifest that is not JSON or that
  `parseInstalled` refuses is printed as `update: .aletha/installed.json: <issue>`, exit 1; none
  at all is no problem.
- The inputs: a flag given wins, else the value the manifest records (`inputs`), else `init`'s
  default through `resolveInputs`. The detection is read fresh (`readRepoFacts`, `detectRepo`), so
  a build tool added since is rendered. A recorded `inputs.cli` that is exactly
  `npx --yes aletha@<release>`, with a release by `init`'s rule (`setup/inputs.ts`, `pinnedCli`:
  plain `<major>.<minor>.<patch>` without leading zeros, not `0.0.0`) older than the running
  version (major, minor and patch compared as numbers), becomes
  `npx --yes aletha@<running version>` when no `--cli` is given (#779; `update/plan.ts`,
  `movedCli`): hooks and CI then resolve the version that ran `update`. Every templated file
  holding the line renders with it (an untouched one is `will be replaced`, a changed one shows
  its difference), and the manifest records the new line. A newer or equal pin, `@0.0.0`, a
  prerelease, a running version that is no release and any other line (`pnpm exec aletha`,
  `npx aletha@1`, `npx -y aletha@0.0.1`) stay as recorded. The refusals of the detection and the
  inputs are `init`'s, printed as `update: <problem>`, exit 1. Without a repository from a flag,
  the manifest or the remote, the policy renders with the `board.repo` of the policy that is
  there, which `init` kept without one; with no policy there it is refused with `init`'s line
  `update: .aletha/policy.json: … pass --repo <owner>/<repo>`. A policy file `init` would refuse
  (`setup/plan.ts`, `policyProblems`: not JSON, not a valid policy) is refused with `init`'s lines
  whether the repository is known or not; a symlink or folder there with the entry's problem.

The paths, in `init`'s report order: each file of the generator skill's template, each wired
harness's hook file, `.aletha/policy.json`, `.aletha/gate.json`, `eslint.config.ratchet.mjs`
(with `package.json`), `.github/workflows/aletha.yml` (with CI `github-actions`), `AGENTS.md`. A
templated file's state is `fileState` ([init-installed.md](init-installed.md)) of the SHA-256 of
its bytes there, of the rendering, and of its manifest entry:

| State              | When                                                  | Behind                                       |
| ------------------ | ----------------------------------------------------- | -------------------------------------------- |
| `current`          | the file equals the rendering                         | no                                           |
| `will be replaced` | the file is what Aletha last wrote, not the rendering | yes                                          |
| `changed locally`  | the file is neither                                   | until the entry records this rendering shown |
| `deleted locally`  | the file is gone, its entry is there                  | no                                           |
| `will be created`  | the file is gone and has no entry                     | yes                                          |

A hook file follows `init`'s merge (`planHooks` with the text there): `current` when the merge
leaves the text, `will be replaced` when it changes it, `will be created` when it is absent; a
file the merge refuses refuses the run, as in `init`. Without a manifest every changed templated
file is `changed locally` and behind.

An entry that is no regular file follows `init` too. A symlink at `AGENTS.md` (which `init` keeps)
is the repository's own: `changed locally` and not behind. So is anything below the generator
skill's folder while that is a real folder, which `init` keeps as a whole: a folder or a symlink
at a template file's path (`create-verification-skill/SKILL.md/`), or a symlinked folder on the
way (`references` pointing elsewhere). A symlink, folder or blocked path anywhere else (a hook
file, the policy, the gate config, the ratchet config, the workflow), a folder at `AGENTS.md`,
and a symlink in place of the generator skill's folder or of a folder above it refuse the run
with `update: <path>: <problem>`, as `init` refuses them.

Output: `<state>: <path>` per path; for each `verify-*` skill folder a `not updated:` line naming
the `create-verification-skill` skill and `<cli> verify lint .agents/skills/<name> --require-verified`
(it is written for the repository, not copied from a template); then
`update: <a> current, <b> will be replaced, <c> changed locally, <d> deleted locally, <e> will be created`;
last `update: behind: <path>, …` and exit 1, or `update: nothing is behind` and exit 0. The tree
is byte for byte as before in every case.

### Writing

A skill whose folder is gone though the manifest records a file of it stays deleted as a whole: every
file of it is `deleted locally`, one its template got since too.

Two kinds of lines name what `update` leaves open. `missing: .aletha/gate.json: no check is in the
group <group>, …` for each published group a kept gate config has no check in, with the row to add;
`--check` counts the config as behind until there is none, whatever the manifest records. The same
line names the row `rule-table` when `AGENTS.md` holds the enforcement table and no check keeps it.
The text of `AGENTS.md` names only rows the kept config has, so a row added there by hand changes
that text: one more `update` records it.
`unrecorded: …` when there is no manifest (0.1.0 wrote none): the changed files it keeps, and how to
take today's text for them. A kept gate config that `init` would refuse refuses the run. Both live in
`open-steps.ts`; `published-conclusions.test.ts` runs them on the files the published 0.1.0 wrote
(`fixtures/init/release-0.1.0.json`).

Without `--check`, `update` plans exactly as `--check` does (same states, same refusals) and
writes nothing while a path is refused. Then, per path in the same order, it first inspects the
path again from the root (every folder on the way a real folder, as `inspect` checks it) and
writes only while it is still what was read: the same file with the same text for a replacement,
nothing for a creation. Otherwise the run stops at that path (below). Then:

| State              | What `update` does                                                                                                                                                                                                              | Line                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `current`          | nothing                                                                                                                                                                                                                         | `current: <path>`                                       |
| `will be replaced` | `replaceFile` (`setup/files.ts`): opened with `O_NOFOLLOW`, so a link put there after the check is not written through                                                                                                          | `replaced: <path>`                                      |
| `will be created`  | `createFile`: exclusive, so an entry that appeared after the check is not overwritten; the generator skill's folder, when absent with every file of it new, by `installSkill` as `init` copies it                               | `created: <path>`                                       |
| `changed locally`  | nothing; the person decides. The line is followed by `lineDiff` (core, `line-diff.ts`) from the file to the rendering, headed `--- <path> (this repository)` and `+++ <path> (aletha <version>)`; a link `init` keeps gets none | `changed locally: <path>` and the diff                  |
| `deleted locally`  | nothing                                                                                                                                                                                                                         | `deleted locally: <path>: aletha init creates it again` |

`<version>` is that of `packages/cli/package.json`, as `aletha --version` prints it. A deleted file
of the generator skill whose folder is there gets `… with the whole skill, once
.agents/skills/create-verification-skill is moved away`, as `init` keeps an existing folder.

`.aletha/installed.json` is rewritten after the other writes with `renderInstalled`: a written
or `current` path records its hash as `written` and `rendered` (a repository set up before the
manifest is adopted this way); a `changed locally` path records the rendering it was shown as
`rendered`, keeping its `written`, or, without an entry, with that rendering as `written` too. For
either `fileState` gives `changed locally` and not behind, so `--check` is green on it after one
`update` until the template changes again (#581); `deleted locally`
keeps its entry. `inputs` are those the paths were rendered with. It is reported as
`created:`, `updated:` or `kept: .aletha/installed.json`.

Then `protected: <path>, …: commit them on a branch; the pull request waits for a human merge`
for the written paths that the repository's `.aletha/policy.json` protects (`parsePolicy`,
`protectedFiles`); in a set-up repository those are the hook files, the workflow, the gate config,
the ratchet's ESLint config (`**/eslint.config.*`) and the policy (`INITIAL_PROTECTED_PATHS`). No
flag is needed for them: the merge is where a human
decides. Last `update: <a> replaced, <b> created, <c> changed locally, <d> deleted locally` and,
when something was written,
`git add <written paths> .aletha/installed.json && git commit -m "chore: update aletha files"`;
exit 0. A second run writes nothing and reports `kept: .aletha/installed.json`.

A write that fails stops the run as `init`'s does: the lines of what was done, then
`update: <path>: could not be written (<cause>): …` and
`update: stopped after <n> of <m> paths; … .aletha/installed.json was not written: run again after the fix`,
exit 1. As the manifest is written last, the next run sees the files written so far as `current`
and records them. Not covered: a folder swapped for a link between the second inspection and the
write itself; `mkdir` and the open follow it, as in `init` (see "Not covered" above).

Tests: `packages/cli/src/init/update/check.test.ts` (`--check`) and `run.test.ts` (writing).
Feature map: `update`.

## Detection

`detectRepo(facts)` is pure. `facts` holds the names of the root's entries (whatever their kind),
the names of the regular files in `.github/workflows/`, and the parsed `package.json` or null. It
returns the detection or the problems. Every rule is a table in `init-detect.ts`, one row per
answer, checked in order; every value carries the fact it rests on, in the words `init detect`
prints in brackets.

For `stack` the line lists every match in row order, then the facts in the same order, for
example `stack: solid, vite-react (dependency solid-js, dependencies vite and react)`. The first
match (`stack`) stays primary for fixtures and verifiers. The ratchet takes presets from all
matches (`stacks`); `node` appears only when there is no match.

| Value            | Rows, in order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Otherwise                           |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `stack`          | `electron`: a dependency `electron`. `next`: a dependency `next`. `angular`: a dependency `@angular/core`. `nuxt`: a dependency `nuxt` (a Nuxt app depends on `vue` too, so it goes first). `vue`: a dependency `vue`, a Vite app with Vue included. `solid`: a dependency `solid-js`, a SolidStart app and a Vite app with Solid included. `vite-react`: dependencies `vite` and `react`. `dependencies` and `devDependencies` count, no other list. The fallback's fact is built from the rows: `no dependency electron, next, @angular/core, nuxt, vue, solid-js, or vite with react`. | `node`, saying that none was found  |
| `packageManager` | The `packageManager` field of `package.json`: the name before `@`. Without the field, the root's lockfile: `pnpm-lock.yaml`; `package-lock.json` or `npm-shrinkwrap.json`; `yarn.lock`; `bun.lock` or `bun.lockb`.                                                                                                                                                                                                                                                                                                                                                                        | `npm`, saying that neither is there |
| `typescript`     | A dependency `typescript`, then a root `tsconfig.json`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | no                                  |
| `buildTools`     | By name, every one found, from the names of the root's entries alone: see `BUILD_TOOLS` below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | an empty list, no problem           |
| `harnesses`      | By name, every one found: `claude` (`.claude` or `CLAUDE.md`), `codex` (`.codex`), `cursor` (`.cursor` or `.cursorrules`), `omp` (`.omp`). The names are those of `aletha hook stop --harness`.                                                                                                                                                                                                                                                                                                                                                                                           | an empty list, no problem           |
| `ci`             | `github-actions`: the first `.yml` or `.yaml` file of `.github/workflows/` by name. `gitlab-ci`: a root `.gitlab-ci.yml`; the PRD puts GitLab after GA, so it is named and nothing is written for it.                                                                                                                                                                                                                                                                                                                                                                                     | `none`                              |

`PACKAGE_MANAGERS` is the package manager table, exported for the planners. Per manager it holds the
lockfiles and what goes into written files: the prefix that runs a package script (`run`), the
prefix that runs an installed binary (`exec`), and the install from the lockfile with lifecycle
scripts off (`install`).

| Manager | `run`      | `exec`      | `install`                                         |
| ------- | ---------- | ----------- | ------------------------------------------------- |
| `pnpm`  | `pnpm run` | `pnpm exec` | `pnpm install --frozen-lockfile --ignore-scripts` |
| `npm`   | `npm run`  | `npx`       | `npm ci --ignore-scripts`                         |
| `yarn`  | `yarn run` | `yarn`      | `yarn install --immutable --mode=skip-build`      |
| `bun`   | `bun run`  | `bunx`      | `bun install --frozen-lockfile --ignore-scripts`  |

The `yarn` row is Yarn 2 and later. Yarn 1 knows neither `--immutable` nor `--mode=skip-build` (its
words are `--frozen-lockfile --ignore-scripts`). The detection keeps the version the
`packageManager` field names (`packageManager.version`, null from a lockfile or a bare name), so a
planner that writes the install command can tell Yarn 1 when the field is there; `yarn.lock` alone
does not tell the two apart, and such a repository gets Yarn 2's words.

Without `package.json` the root has no `stack`, `packageManager` or `typescript`
(`RepoDetectionWithoutPackageJson`, `packageJson: false`): `init detect` prints
`stack: none (no package.json)`, `package manager: none (no package.json)` and `typescript: no`,
never a guessed `npm`. Such a root needs a build tool, or it is refused.

`BUILD_TOOLS` is the build tool table, the shape of `PACKAGE_MANAGERS`, checked in order. Per tool
it holds the root entries that show it, the first found being the fact (`files`), the manifest a
lockfile must sit next to (`beside`), and the tools found before it that make the row none
(`unless`). Only names count: no file is opened.

| Tool       | Files, the first found being the fact                                        | Condition                       |
| ---------- | ---------------------------------------------------------------------------- | ------------------------------- |
| `maven`    | `pom.xml`                                                                    |                                 |
| `gradle`   | `build.gradle`, `build.gradle.kts`, `settings.gradle`, `settings.gradle.kts` |                                 |
| `cargo`    | `Cargo.toml`                                                                 |                                 |
| `uv`       | `uv.lock`                                                                    | next to `pyproject.toml`        |
| `poetry`   | `poetry.lock`                                                                | next to `pyproject.toml`        |
| `pip`      | `pyproject.toml`, `requirements.txt`                                         | neither `uv` nor `poetry` found |
| `composer` | `composer.json`                                                              |                                 |
| `go`       | `go.mod`, `go.work`                                                          |                                 |

Each detected build tool carries its gate row as `check` (`{ id, run }`), chosen from the root's
entries by `buildToolRow` (`build-tool-rows.ts`): a wrapper at the root pins the tool's version,
`Cargo.lock` the crates. A tool whose lockfile has a rival next to the same manifest (`uv.lock`
and `poetry.lock` next to `pyproject.toml`) is marked `rival: true`: which row stays is undecided.

| Tool       | Row id         | Run                                                               |
| ---------- | -------------- | ----------------------------------------------------------------- |
| `maven`    | `maven-verify` | `./mvnw -B verify` with `mvnw` at the root, else `mvn -B verify`  |
| `gradle`   | `gradle-check` | `./gradlew check` with `gradlew` at the root, else `gradle check` |
| `cargo`    | `cargo-test`   | `cargo test --locked` with `Cargo.lock`, else `cargo test`        |
| `uv`       | `pytest`       | `uv run pytest`                                                   |
| `poetry`   | `pytest`       | `poetry run pytest`                                               |
| `pip`      | `pytest`       | `python -m pytest`                                                |
| `composer` | `phpunit`      | `vendor/bin/phpunit`                                              |
| `go`       | `go-test`      | `go test ./...`                                                   |

A root with `package.json` and a build manifest shows both: its JavaScript values as without the
manifest, and the build tools. `init` sets it up as a JavaScript repository and writes each build
tool's row into the planned `.aletha/gate.json`, after the script rows and before `ratchet`
([init-gate.md](init-gate.md)). No build tool gets a ratchet row: that is the stack packs' (#683
to #687). Rival Python lockfiles get no row and no toolchain in the workflow; the detection's `rivalLockfiles` names both files,
and `init` prints it as a next step: delete the stale one, then add the remaining tool's row.

### What is refused

What the facts do not decide is a problem, one line naming its fix, never a guess. `init detect`
prints each as `init detect: <problem>` and exits 1.

- Neither `package.json` nor a build manifest at the root: the line names every manifest init
  knows (`package.json`, then the `files` of each `BUILD_TOOLS` row without `beside`).
- On a root without `package.json`, lockfiles of two build tools next to one manifest (`uv.lock` and
  `poetry.lock` next to `pyproject.toml`): the line names each file with its tool; delete the stale
  one. With `package.json` the JavaScript values decide setup, and both tools are listed.
- A `package.json` that is no JSON object, whose `dependencies` or `devDependencies` is no object,
  or whose `packageManager` is no string of printable ASCII characters without spaces (one line per
  key; the value is not printed).
- Lockfiles of two or more managers without the `packageManager` field: the line names each file
  with its manager, and the field. With the field the lockfiles are not looked at. Two lockfiles of
  one manager are no problem.
- A `packageManager` value of a manager the table does not know.
- A `.yml` or `.yaml` file in `.github/workflows/` whose name holds a control character, a format
  character (a bidi override, a zero-width character) or a line break: the name would be printed as
  the CI fact. The line shows the name with these characters as `\u{…}` (`onOneLine`).

So no control or format character of a repository reaches the terminal, and nothing a repository
holds adds a line to the output: the facts are fixed names from the tables, the checked
`packageManager` value, or a checked workflow file name.

Decided, with the reason shown: several harnesses are all listed, by name; without a harness entry
the list is empty; with GitHub Actions and GitLab CI both there the answer is `github-actions`, the
first row.

Only the root counts. A monorepo root is read as its own manifest says: a `workspaces` key,
`pnpm-workspace.yaml` and the workspace packages are not read, so a framework that only a workspace
package depends on is not seen and the stack is `node`. The three reference fixtures have a
`pnpm-workspace.yaml` of their own without packages, so that file cannot stand for a monorepo.

### Reading

`readRepoFacts(root)` in `packages/cli/src/init/detect.ts` lists the root and `.github/workflows`
and reads `package.json`; it opens nothing else, runs nothing and needs no install, so a fixture
with its own install is read as a plain folder. It follows no symlink below the root: `.github` and
`workflows` count only as folders, a workflow file only as a regular file, and a `package.json` that
is a symlink or a folder is refused. The root itself may be a link to a folder. Refused here, in the
same form as core's problems: a root that is no folder, a `package.json` that is not JSON (the
parser's message goes through `onOneLine`), and a folder or file the file system does not let it
read (the line names the path and the error code).

## `aletha init detect [--root <dir>]`

Prints exactly six lines and exits 0; `--root` defaults to the working directory. It writes
nothing.

    stack: next (dependency next)
    package manager: pnpm (packageManager pnpm@11.25.0)
    typescript: no
    build tools: none
    harness: none
    ci: none

With harnesses and CI: `harness: claude, cursor (.claude, .cursor)`,
`ci: github-actions (.github/workflows/ci.yml)`. With build tools, by name, their facts in the
same order: `build tools: gradle, maven (build.gradle.kts, pom.xml)`. A Cargo root without
`package.json`:

    stack: none (no package.json)
    package manager: none (no package.json)
    typescript: no
    build tools: cargo (Cargo.toml)
    harness: none
    ci: none

Feature map: `init-detect`.
