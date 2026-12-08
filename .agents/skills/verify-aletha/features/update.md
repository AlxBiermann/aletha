---
covers:
  - "packages/cli/src/init/update/**"
  - "packages/cli/src/init/setup/render.ts"
last_verified: 2026-12-08
status: verified
---

# update

## Sub-features

- `aletha update --check [--root DIR] [--harness NAMES] [--repo OWNER/REPO] [--cli COMMAND-LINE]`
  says, per file `aletha init` writes from a template, whether it is behind what this Aletha
  renders now (#581). It writes nothing: the tree is byte for byte as before, mtimes included.
- `--check` is required until the writing mode exists (#745): `aletha update` alone is refused by
  commander with `error: required option '--check' not specified`, exit 1.
- Inputs: a flag given wins, else the value `.aletha/installed.json` records, else `init`'s
  default. The detection is read fresh, so a build tool added since is rendered. The refusals of
  the detection and the inputs are `init`'s, printed as `update: ` and the problem, exit 1.
  Without a repository from a flag, the manifest or the remote, the policy renders with the
  `board.repo` of the policy that is there (`init` keeps a policy without knowing the
  repository); a policy `init` would refuse then is refused with `init`'s lines: `pass --repo`
  when it is absent, the entry's problem for a symlink, the reader's issues when it is not JSON.
- A manifest that is not JSON or that `readInstalled` refuses (a hash `md5:0`):
  `update: .aletha/installed.json: ` and the issue, exit 1.
- The paths, in `init`'s report order: each file of the generator skill's template, each wired
  harness's hook file, `.aletha/policy.json`, `.aletha/gate.json`, `eslint.config.ratchet.mjs`
  (with `package.json`), `.github/workflows/aletha.yml` (with CI `github-actions`), `AGENTS.md`.
  One line each: `current`, `will be replaced`, `changed locally`, `deleted locally` or
  `will be created`, a colon and the path. A templated file's state is core's `fileState` with the
  SHA-256 of the file and of the rendering; a hook file is `current` when `init`'s merge leaves it,
  `will be replaced` when the merge changes it, `will be created` when it is absent.
- A symlink at `AGENTS.md`, and anything below the generator skill's folder while that is a real
  folder (a folder at `SKILL.md`'s path, a symlinked `references`), which `init` keeps, is
  `changed locally` and not behind. A symlink or folder where `init` refuses one (a hook file,
  the policy, the gate config, the ratchet config, the workflow, a folder at `AGENTS.md`, a
  symlink in place of the skill's folder or above it) refuses the run with `update: ` and the
  path's problem, as does a hook file `init` cannot merge.
- Each `verify-*` skill folder gets a `not updated:` line: it was written by the
  `create-verification-skill` skill for the repository, so the line names that skill and
  `verify lint` with `--require-verified`.
- Then the counts, `update: 1 current, 0 will be replaced, …`, and last `update: behind: ` with
  the paths behind (exit 1) or `update: nothing is behind` (exit 0). Behind: `will be replaced`,
  `will be created`, and `changed locally` unless the manifest records the current rendering (a
  file edited after `init` is not behind; on a repository without a manifest it is).

## How to get to it (user POV)

In a repository set up by `aletha init`, run `aletha update --check`, by hand or as a gate row or
CI step. During development the command is `node packages/cli/src/bin.ts update --check`. A user
sees one line per file with its state, the counts, and which files are behind.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs update`. In a copy of
`fixtures/init/detect/cargo/` with an empty `.github/workflows/ci.yml` it runs `init` with
`--cli "npx --yes aletha@0.0.0" --repo acme/crate --harness claude` and adds a folder
`.agents/skills/verify-crate`. Each `update` run is checked to leave every path, its bytes and its
mtime as they were. Right after `init`: every path `current` (generator files, `.claude/settings.json`,
policy, gate config, workflow, `AGENTS.md`), the `not updated:` line of `verify-crate`,
`update: 10 current, 0 will be replaced, …`, `update: nothing is behind`, exit 0. With a line
appended to `AGENTS.md`: `changed locally: AGENTS.md` and still exit 0. With the workflow replaced
by `gate workflow --cli …` (no build tools, what an older Aletha wrote) and its manifest entry
recording that text: `will be replaced: .github/workflows/aletha.yml`,
`update: behind: .github/workflows/aletha.yml`, exit 1. Then `update` without `--check` is refused
by commander, and a manifest `{` with `update: .aletha/installed.json: (root): not JSON: `, exit 1.

## Gotchas

- `update` never runs the CLI line, so the drive uses a published-looking line and no path of this
  machine appears in the transcript.
- The workflow's rendering depends on the root's names only for build tools' files (`Cargo.lock`,
  `mvnw`): the files `init` added since are not among them, so the fresh detection renders the
  same text `init` wrote.
- A symlinked `AGENTS.md`, a folder and a symlinked folder inside the generator skill, a symlink
  at the policy, a hook file `init` cannot merge, a policy `init` kept without a repository and
  one it refuses without one are asserted in `packages/cli/src/init/update/run.test.ts`, not
  driven here; which entries `init` keeps and which it refuses is in the `init` map.
