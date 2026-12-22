---
covers:
  - "packages/cli/src/init/update/**"
  - "packages/cli/src/init/setup/render.ts"
  - "packages/cli/src/init/setup/groups.ts"
  - "fixtures/init/release-0.1.0.json"
last_verified: 2026-12-22
status: verified
---

# update

## Sub-features

- `aletha update [--check] [--root DIR] [--harness NAMES] [--repo OWNER/REPO] [--cli COMMAND-LINE]`
  compares, per file `aletha init` writes from a template, what is there with what this Aletha
  renders now (#581). With `--check` it writes nothing: the tree is byte for byte as before,
  mtimes included. Without it (#745) it plans the same way, refuses the same way and writes
  nothing while a path is refused, then writes (see the last sub-features).
- Inputs: a flag given wins, else the value `.aletha/installed.json` records, else `init`'s
  default. Detection runs again, so a new build tool or a second stack's presets are rendered.
  Adding Angular changes both the ESLint config and the gate's template edit filter. Install
  `typescript-eslint`, `@angular-eslint/template-parser` and `@angular-eslint/eslint-plugin-template`
  before running that gate; `update` does not install dependencies. The refusals of
  the detection and the inputs are `init`'s, printed as `update: ` and the problem, exit 1.
  Without a repository from a flag, the manifest or the remote, the policy renders with the
  `board.repo` of the policy that is there (`init` keeps a policy without knowing the
  repository); without one there, or with a local-tracker policy that has no `board` (#921),
  `pass --repo` refuses. A policy file `init` would refuse (not
  JSON, `{"version": 1}`) is refused with `init`'s lines whether the repository is known or not;
  a symlink there with the entry's problem.
- A pinned release moves forward (#779): without `--cli`, a recorded `inputs.cli` that is exactly
  `npx --yes aletha@<release>` (plain `<major>.<minor>.<patch>` without leading zeros, not
  `0.0.0`, `init`'s rule) older than the running version (major, minor, patch as numbers) becomes
  `npx --yes aletha@<running version>`: every templated file holding it (hook file, gate config,
  workflow, pull-request template, `AGENTS.md`) renders with it, so untouched ones are `will be replaced` (behind) and
  replaced on a write, and the manifest records the new line. A newer or equal release, `@0.0.0`,
  a prerelease, any other line and a `--cli` given stay as they are; the drive keeps one other
  form, and `packages/cli/src/init/update/check.test.ts` asserts the rest (`npx -y aletha@0.0.1`,
  `npx aletha@1`, `pnpm exec aletha`, `@00.0.1`, `0.9.0` to `0.10.0`).
- A manifest that is not JSON or that `readInstalled` refuses (a hash `md5:0`):
  `update: .aletha/installed.json: ` and the issue, exit 1.
- The paths, in `init`'s report order: each file of the skill `correct` (#1205)
  and of the generator skill's template, each wired
  harness's hook file, `.aletha/policy.json`, `.aletha/gate.json`, `eslint.config.ratchet.mjs`
  (with `package.json`), each detected build tool's lint preset config (`.aletha/ratchet/ruff.toml`
  on a uv, Poetry or pip root without rival lockfiles, #802), `.github/workflows/aletha.yml` (with
  CI `github-actions`), on an Electron app with a layout `init` can tell
  `.aletha/ratchet/dependency-cruiser.cjs` (#1231), `.github/pull_request_template.md` (#1203; not when the repository has a
  template at another place GitHub reads, or `.github` is no real folder), `AGENTS.md`. A folder
  `correct` that no manifest entry and no file with the template's text shows to be Aletha's is the
  repository's own skill: it is neither compared nor added to. A root set up by 0.1.0 has the gate
  config (groups, the `evidence` row, `stop.reflect`), the workflow and the hook files of Cursor and
  Codex behind, and the template and the skill `will be created`. On a Python root the rendered `.aletha/gate.json` holds the
  `ratchet` row with the ruff step and `AGENTS.md` names its `update` and `admit` commands, so on a
  root `init` set up before #802 both are behind and `.aletha/ratchet/ruff.toml` is
  `will be created`. After the update the `ratchet` row is red until ruff is installed and the
  baseline holds its counts; `update` prints no next step for that, the row's `fix` names both:
  install its tool (ruff with `uv add --dev ruff`), Poetry's and pip's install likewise, and the
  command that creates the baseline. Likewise a root with `mypy.ini` or `.mypy.ini` (#804), or
  with `.importlinter` (#807), and a Python build tool renders `.aletha/gate.json` with the `mypy`
  or `import-linter` row after the build tool's row, so on a root `init` set up before it the gate
  config is behind. And on a root with any build tool the rendered `.aletha/gate.json` holds the
  `aletha-rules` step of Aletha's own rules in its `ratchet` row and `AGENTS.md` names `aletha`
  and `.aletha/gate.json` (#821), so on a root `init` set up before it both are behind; after the
  update the row is red until the baseline holds the rules' counts, which its `fix` names. And a
  Composer root with `psalm.xml` or `psalm.xml.dist` renders `.aletha/gate.json` with the `psalm`
  step after PHPMD's in its `ratchet-exec` row (#839), so on a root `init` set up before it the
  gate config is behind; `update` renders it as `init` does (`render.ts`, `ratchetSteps`), and the
  `init` drive covers that rendering.
  One line each: `current`, `will be replaced`, `changed locally`, `deleted locally` or
  `will be created`, a colon and the path. A templated file's state is core's `fileState` with the
  SHA-256 of the file and of the rendering; a hook file is `current` when `init`'s merge leaves it,
  `will be replaced` when the merge changes it, `will be created` when it is absent.
- A symlink at `AGENTS.md`, and anything below the generator skill's folder while that is a real
  folder (a folder at `SKILL.md`'s path, a symlinked `references`), which `init` keeps, is
  `changed locally` and not behind. A symlink or folder where `init` refuses one (a hook file,
  the policy, the gate config, the ratchet configs, the workflow, a folder at `AGENTS.md`, a
  symlink in place of the skill's folder or above it) refuses the run with `update: ` and the
  path's problem, as does a hook file `init` cannot merge.
- Each `verify-*` skill folder gets a `not updated:` line: it was written by the
  `create-verification-skill` skill for the repository, so the line names that skill and
  `verify lint` with `--require-verified`.
- Then the counts, `update: 1 current, 0 will be replaced, …`, and last `update: behind: ` with
  the paths behind (exit 1) or `update: nothing is behind` (exit 0). Behind: `will be replaced`,
  `will be created`, and `changed locally` unless the manifest records the current rendering (a
  file edited after `init` is not behind; on a repository without a manifest it is).
- For each published group a kept gate config has no check in:
  `missing: .aletha/gate.json: no check is in the group <group>, so aletha/<group> fails on every pull request: under checks <what to add>`.
  Likewise, when `AGENTS.md` holds the enforcement table and no check of a kept config is the
  built-in `aletha/rule-table`, one `missing:` line with that row (#1231).
  With one such line `--check` exits 1 and names the config behind, also when the manifest records
  it as the repository's own. A kept gate config the gate refuses refuses the run.
- Without a manifest (0.1.0 wrote none) two `unrecorded:` lines name the changed files kept, and the
  way to today's text: move them out of the repository, then `init` with the CLI line and repository
  of this run.
- Without `--check`: each path is inspected again from the root right before its write and
  written only while it is what was read (same text, or still absent); a folder on the way that
  became a link or a file edited since planning stops the run. `will be replaced` is written with
  `replaceFile` (`O_NOFOLLOW`, so a link put there after that check is not written through) as `replaced: <path>`; `will be created` with
  `createFile` (exclusive) as `created: <path>`, or the whole generator skill by
  `installSkill` when its folder is absent and every file of it is new. `current` is named;
  `changed locally` is not written and is followed by the diff (`lineDiff`) from the file to the
  rendering, headed `--- <path> (this repository)` and `+++ <path> (aletha <version>)`; a link
  `init` keeps gets no diff. `deleted locally` is not written:
  `deleted locally: <path>: aletha init creates it again` (inside a generator skill that is
  there: `… with the whole skill, once .agents/skills/create-verification-skill is moved away`).
- A tracked skill whose folder is gone though the manifest records a file of it was deleted: every file
  of it is `deleted locally` and none is written, also one the template got since.
- Then `.aletha/installed.json`, last: a written or `current` file records its hash as `written`
  and `rendered`; a `changed locally` file records the rendering it was shown as `rendered`
  (keeping its `written`, or without an entry with that rendering as `written` too), so `--check`
  is green on it after one `update` until the template changes again; `inputs` are the run's.
  `created:`, `updated:` or `kept:` with the path.
- Then `protected: <path>, …: commit them on a branch; the pull request waits for a human merge`
  for the written paths the repository's policy protects (`protectedFiles`), the counts
  `update: <a> replaced, <b> created, <c> changed locally, <d> deleted locally` and, when it wrote
  something, `git add <paths> .aletha/installed.json && git commit -m "chore: update aletha files"`.
  Exit 0. A second run writes nothing and reports `kept: .aletha/installed.json`.
- A write that fails (`EACCES`, a link put there, a parent folder swapped for a link, a file
  edited since planning) stops the run:
  `update: <path>: could not be written (<cause>): …` and
  `update: stopped after <n> of <m> paths; … .aletha/installed.json was not written: …`, exit 1.
  The manifest stays as it was, so the next run sees the written files `current` and goes on.

## How to get to it (user POV)

In a repository set up by `aletha init`, run `aletha update` after upgrading Aletha, or
`aletha update --check` as a gate row or CI step. During development the command is
`node packages/cli/src/bin.ts update`. A user sees one line per file with its state or what was
written, the diff of each file changed locally, the protected paths written, and the commit to make.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs update`. In a copy of
`fixtures/init/detect/cargo/` with an empty `.github/workflows/ci.yml` it runs `init` with
`--cli "npx --yes aletha@0.0.0" --repo acme/crate --harness claude` and adds a folder
`.agents/skills/verify-crate`. Each `update` run is checked to leave every path, its bytes and its
mtime as they were. Right after `init`: every path `current` (the three files of `correct`, all eleven generator files including
`references/http.md`, `references/tty.md`, `references/vue.md`, `references/python.md`,
`references/angular.md` and `references/spring.md`, `.claude/settings.json`,
policy, gate config, the clippy preset's `.aletha/ratchet/clippy.toml`, workflow, pull-request template, `AGENTS.md`), the
`not updated:` line of `verify-crate`, `update: 21 current, 0 will be replaced, …`,
`update: nothing is behind`, exit 0. With a line
appended to `AGENTS.md`: `changed locally: AGENTS.md` and still exit 0. With the workflow replaced
by `gate workflow --cli …` (no build tools, what an older Aletha wrote) and its manifest entry
recording that text: `will be replaced: .github/workflows/aletha.yml`,
`update: behind: .github/workflows/aletha.yml`, exit 1. Then `update` writes:
`replaced: .github/workflows/aletha.yml`, `changed locally: AGENTS.md` with the diff headed
`--- AGENTS.md (this repository)` and the removed line `-Our own rule.`,
`updated: .aletha/installed.json`, the `protected:` line naming the workflow,
`update: 1 replaced, 0 created, 1 changed locally, 0 deleted locally` and the `git add … && git commit`
line, exit 0. `update --check` after it: `update: nothing is behind`, exit 0. A second `update`
leaves the tree as it was and reports `kept: .aletha/installed.json`. Last a manifest `{` with
`update: .aletha/installed.json: (root): not JSON: `, exit 1. Then, in a second Cargo copy, `init`
with `--cli "npx --yes aletha@0.0.1"`: `update --check` names `.claude/settings.json`,
`.aletha/gate.json`, `.github/workflows/aletha.yml`, `.github/pull_request_template.md` and
`AGENTS.md` `will be replaced` and behind, exit 1; `update` replaces those five and `updated: .aletha/installed.json`, the manifest's
`inputs.cli` is `npx --yes aletha@<version>` with the `version` of `packages/cli/package.json`,
and `update --check` after it says `update: nothing is behind`, exit 0. Last, in a third Cargo
copy set up with `--cli "pnpm dlx aletha@0.0.1"`, a line of another form: `update --check` names
those five files `current` and says `update: nothing is behind`, exit 0. Then a uv root
(`pyproject.toml`, `uv.lock`) set up with the harness codex, and two configs added to it one by
one, `mypy.ini` then `.importlinter`: before each, `update --check` names `.aletha/gate.json`
`current` and nothing behind, exit 0; with the config added it names `.aletha/gate.json`
`will be replaced` and it and `AGENTS.md`, whose table names the new row, behind, exit 1; `update`
prints `replaced: .aletha/gate.json` and `replaced: AGENTS.md`, and the
written config's first rows are `pytest=uv run pytest`,
`mypy=uv run --no-sync mypy --no-incremental .` and, after `.importlinter`,
`import-linter=uv run --no-sync lint-imports --config .importlinter --no-cache`.
On a Solid root with React but no Vite, `init` writes no React preset. Adding Vite to
`devDependencies` leaves Solid first, but `update --check` reports `eslint.config.ratchet.mjs`
behind (exit 1) and `update` writes the React preset before Solid.

Last the files the published 0.1.0 wrote (`fixtures/init/release-0.1.0.json`), without a manifest:
`update` keeps `.aletha/gate.json` and prints both `unrecorded:` lines and the three `missing:` lines;
`update --check` after it exits 1 with `update: behind: .aletha/gate.json`; with the files it names
moved away and `init` run, `update --check` says `update: nothing is behind`.

## Gotchas

- `update` never runs the CLI line, so the drive uses a published-looking line and no path of this
  machine appears in the transcript.
- The workflow's rendering depends on the root's names only for build tools' files (`Cargo.lock`,
  `mvnw`): the files `init` added since are not among them, so the fresh detection renders the
  same text `init` wrote.
- A symlinked `AGENTS.md`, a folder and a symlinked folder inside the generator skill, a symlink
  at the policy, a hook file `init` cannot merge, a policy `init` kept without a repository and
  one it refuses are asserted in `packages/cli/src/init/update/check.test.ts`; the writing mode's
  refusal, a link put at a planned path after planning, a write that fails and the rerun, the
  adoption of a repository without a manifest and the whole generator skill created are asserted
  in `packages/cli/src/init/update/run.test.ts`. None is driven here; which entries `init` keeps
  and which it refuses is in the `init` map.
- The table in `AGENTS.md` names only rows the kept gate config has (#1231). A row added there by
  hand changes the rendered text, so an edited `AGENTS.md` is behind until one more `update`
  records it. The row `rule-table` is rendered only where `AGENTS.md` holds the block or is still
  to be created.
