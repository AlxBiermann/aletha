---
covers:
  - "packages/core/src/verify-skill*"
  - "packages/core/src/feature-map*"
  - "packages/cli/src/verify-skill/index.ts"
  - "packages/cli/src/verify-skill/lint*"
  - "packages/cli/src/verify-skill/record*"
  - "packages/cli/src/verify-skill/skill-dir*"
  - "fixtures/verify-skill/verify-ok/**"
last_verified: 2026-12-22
status: verified
---

# verify lint

## Sub-features

- Checks a generated `verify-<app>` skill folder against its contract
  (`docs/architecture/verify-skill.md`) without a model and without running any of its code.
- A path that is not a folder, or a folder without `SKILL.md`, is refused with one line
  `verify lint: cannot read <dir>: <reason>`, exit 1.
- Otherwise one line per finding, `<dir>/<file>:<line> <message>` or `<dir>/<file>: <message>`,
  each naming the rule and its fix, then `verify lint: N finding(s) in <name>`, exit 1; or
  `verify lint ok: <name> (N feature(s), K verified)`, exit 0.
- Findings come in this order, each group sorted by file and line: structure (a symlink pointing
  out of the folder is refused and not followed; `features` and `drivers` are folders), required
  files (`SKILL.md`, `app.mjs`, `features/README.md` as regular files, at least one feature map),
  `SKILL.md` (frontmatter `name` and `description` by the rules of `aletha skills lint`, in its
  words and at the key's line: `name` lowercase kebab-case, at most 64 characters, equal to the
  folder; `description` of 1 to 1024 characters that says `Use when`; plus `name` matching
  `verify-<app>`; the H2 sections `Launch`, `Doctor`, `Drive`, `Evidence`, `Cleanup`, `Helpers`
  exactly and in order, none empty, no placeholder), every
  feature map with the findings and messages of `aletha map lint` (shared code in
  `packages/core/src/feature-map.ts`), those of its `aletha-states` block included when it has one
  (#1096, feature `map-states`), and a kebab-case id, map and driver pairs (one regular
  `drivers/<id>.mjs` per map, nothing else in `drivers/`), the README rule (no table line, no line
  naming a map file: the folder is the list), modules outside `app.mjs` and `drivers/` (a `.js`,
  `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts` file anywhere else, a dotfile in `drivers/` included, is
  refused with the fix "move it into app.mjs or a driver", since no run record binds it; none for
  a path that carries a protected name, #446), and protected names anywhere and in any case
  (`scripts/`, `AGENTS.md`, `CLAUDE.md`, `package.json`, the lockfiles and config of pnpm, npm,
  Yarn and Bun, `tsconfig*.json`, `eslint.config.*`, `.gitattributes`, `CODEOWNERS`, and since
  #693 every other file name `INITIAL_PROTECTED_PATHS` protects: the manifests, lockfiles,
  toolchain files and lint and compiler config of Maven, Gradle, Cargo, Python, Composer and Go,
  such as `pyproject.toml`, `Cargo.lock` or `.golangci.yml`, since #714 the toolchain version
  files `.java-version`, `.sdkmanrc`, `.tool-versions`, `.python-version`, `.php-version` and
  `.go-version`, while `.nvmrc` and `.node-version` stay allowed, and since #730 uv's and
  Poetry's settings `uv.toml` and `poetry.toml`; their folders and wrapper
  scripts, `.cargo/` or `gradlew`, stay allowed).
- Run records (#370): a map with `status: verified` needs `features/<id>.run.json` that parses
  by the schema (`verdict` `ok` included), names the feature, has the map's `last_verified` as its
  `date` and the current sha256 of `app.mjs`, `drivers/<id>.mjs` and the map (its `status` and
  `last_verified` lines left out). Otherwise one finding at the map's `status` line:
  `status verified without a recorded passing run of these files (<reason>); run aletha verify drive <id> --record`.
  A record without its map is a finding. A record next to a `draft` or `stale` map is ignored
  without reading it, even if its JSON is malformed.
  These findings come after the contract's and do not stop `verify doctor|drive`.
- `--require-verified` also refuses a draft (no feature with a matching record):
  `verify lint: <name> is a draft: no feature has a recorded passing run; run aletha verify drive <feature> --record (features: <ids>)`,
  exit 1.
- Other files in `features/` (the run records), other folders (`references/`) and dotfiles in
  `drivers/` (`.DS_Store`, as `drive.mjs` skips them) are allowed, as long as none is a module.

## How to get to it (user POV)

From the repo root run `aletha verify lint .agents/skills/verify-<app>`. During development the
command is `node packages/cli/src/bin.ts verify lint <dir>`. A user sees the ok line, or one line
per problem to fix in the skill folder.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs verify-lint`. Each case copies
`fixtures/verify-skill/verify-ok/` into an `aletha-verify-*` temp dir, changes the copy, and runs
the CLI in that dir. It asserts the exact ok line for the unchanged copy; the one-line refusal for
a missing folder and for a folder without `SKILL.md`; and for each check one refusal naming file,
line and rule: a symlink out of the folder, missing `app.mjs`, missing `features/README.md`, no
map, a renamed folder, a description without `Use when`, a missing `## Cleanup`, a placeholder,
a map without `## Gotchas`, a map without driver, a driver without map, a stray file in
`drivers/`, a table line and a map name in the README, a module in `lib/` and a dotfile module in
`drivers/`, and the protected names (among them `pyproject.toml`, `uv.toml`,
`references/poetry.toml`, `references/Cargo.lock` and `references/.golangci.yml`). A case with toolchain version files asserts the whole
output: `.tool-versions` and `references/.python-version` refused, `.nvmrc` and
`references/.node-version` allowed, 2 findings. A last case with four problems asserts the whole
output: grouped order, one line each, the count. The record
cases: `--require-verified` refuses the draft fixture, a hand-set `status: verified` is refused,
then a copy whose driver is replaced by one without a browser is recorded with
`verify drive counter --record`, passes `--require-verified` with `1 verified`, and each change
to a copy of it is refused with its exact line: a driver edited after the run, a record for
another feature, a failing verdict, a record that is no JSON, a record without its map; a record
next to a draft map is ignored.

## Gotchas

- What counts as verified here decides what `aletha factory smoke` drives after a merge.
- `aletha map stale` reads a map through the same lint (`readFeatureMapHead`), from a commit.
- This repo's own `verify-aletha` skill has another layout (a runner under `scripts/`, no
  `app.mjs`, placeholders in indented code blocks) and does not pass; the rules are not bent to it.
- Placeholder detection skips inline code and fenced code blocks, not four-space indented code:
  write command syntax such as `<feature>` in backticks or a fence.
- The frontmatter parser is the feature map's YAML subset: `key: value` scalars, lists, `>` and
  `|` block scalars, and one level of nested `key: value` maps (such as `metadata`). Deeper
  nesting is an unsupported frontmatter line, and text after ` #` in a plain scalar is a comment
  (inside a flow list it is refused); a value that is only a comment (`key: # …`) is empty (#606).
  A quoted scalar keeps a `#` inside its quotes and may be followed by a ` # comment` only; other
  text after its closing quote, or an escape JSON does not know, is a finding at its line (#567).
  So is a value that starts with a YAML indicator (#594). The reader keeps the rejected text for
  the `name` and `description` rules. Flow lists stay readable here, as in `map lint`.
  The skill's own `SKILL.md` under `.agents/skills/` is also judged by `skills lint`,
  which refuses a flow list there as Stage 0 does.
- The drive asserts exact line numbers in `fixtures/verify-skill/verify-ok/`, which the map
  covers: a fixture edit means driving again and adjusting the driver's expected lines. Since its
  Evidence section grew to two lines (#770), they are `SKILL.md:3` (description), `:35` (a
  removed `## Cleanup`) and `:40` (an appended placeholder).
- The `name` and `description` messages come from `packages/core/src/skill.ts`
  (`skillFrontmatterRules`), shared with `aletha skills lint` and pinned to Stage 0's
  `gate:skills` by `fixtures/skills/cases/`: change their words there, then drive `skills-lint`
  and this feature.
- Symlinks are never followed: one that stays inside the folder is listed but is no regular file,
  so it cannot stand in for `app.mjs`, a map, or a driver. The skill folder itself may be reached
  through a symlink; the name checked is that of its real folder.
- `app.mjs` and the drivers are only checked to exist; `aletha verify doctor` checks their
  exports (feature `verify-drive`), which shares `loadVerifySkill` and reads each map's `status`
  from the lint's features. The fixture's `app.mjs` starts the app's server with `ctx.start` (no
  rule of the lint), and its `SKILL.md` keeps its line count, which the drive's expected lines
  depend on.
- A record is evidence for a reviewer, not a signature: a record written by hand with the right
  hashes passes. It binds `app.mjs`, the driver and the map, not `SKILL.md` (instructions the run
  never reads) and not the app's source. A file with a module extension elsewhere in the skill is
  refused by the lint instead of bound (#446); `node:` and package imports, an import that leaves
  the skill folder, one driver importing another, and code loaded from a file without a module
  extension (extensionless, a JSON module, anything through `createRequire`) stay outside the
  record.
- The record cases record with a browserless driver so this drive needs no Playwright; the real
  browser record runs in the `verify-drive` drive.
- `packages/cli/src/verify-skill/index.ts` also exports `installSkill` for `aletha init`
  (#468) and `skillTemplate`, the files and bytes of the skills `init` installs that `init` records in
  `.aletha/installed.json` (#743); those lines change nothing `verify lint` does. Their feature
  is `init`.
- `packages/core/src/verify-skill-run-processes.ts`, under this map's `verify-skill*` glob, holds
  the process record and the plan of `aletha verify cleanup` (feature `verify-drive`); its
  `session` field (#523) changes nothing `verify lint` does.
- The module's `index.ts` also exports the environment and the clock of a run since #1228, for `aletha factory run`; `verify lint` uses neither.
- The lint checks that `app.mjs` exists, not what `launch` resolves to: that an app without an address
  says `url: null` (#1230) is the runner's check, so a skill for a command lints like any other.
- `VERIFY_SESSION_DRIVERS` in `verify-skill-run-processes.ts` names the drivers whose sessions a run closes
  (`mobile` since #1237); it changes nothing `verify lint` does.
