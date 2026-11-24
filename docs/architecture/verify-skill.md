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
| `app.mjs`            | A regular file exporting `doctor(ctx)` and `launch(ctx)` (the exports are the runner's to check, #368).                                                                                                                                                     |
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
findings and the features (`id`, `map`, `driver`).

Report order, each group sorted by file and line, one line per finding naming the rule and its fix:
structure (symlinks out, `features` and `drivers` not folders), required files, `SKILL.md`
(frontmatter, sections, placeholders), each map (`lintFeatureMap`, the same findings and messages as
`trellis map lint`), map and driver pairs, the README rule, protected names. `SKILL.md` and the maps
share one implementation: `lintMarkdownContract` in `core/src/feature-map.ts` takes a frontmatter
schema, the required sections and the file kind. A path that is no folder with a `SKILL.md` is
refused with one line `verify lint: cannot read <dir>: <reason>`.

## What the later tickets build on

- `loadVerifySkill(dir)` in `cli/src/verify-skill/lint.ts` is the entry for every `trellis verify`
  command that needs a valid skill: the skill's real `root` and the lint (`name`, `features`,
  `findings`), or a one-line refusal. `trellis verify doctor|list|drive` (#368) refuse a skill with
  findings and take the features from it.
- The run record and the rule that `status: verified` needs it (#370) go into
  `core/src/verify-skill.ts` and this lint; the record files in `features/` are already allowed.
- Each subcommand is its own `Command` in its own file of the module, added in
  `cli/src/verify-skill/index.ts`, so `program.ts` keeps one line for `verify`.

This repo's own `verify-trellis` skill predates the contract (a runner under `scripts/`, no
`app.mjs`) and does not pass `verify lint`; its layout is described in its `SKILL.md`.
