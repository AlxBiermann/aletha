---
covers:
  - "packages/cli/src/verify-skill/new*"
  - "packages/cli/src/verify-skill/template/verify-app/**"
last_verified: 2026-12-09
status: verified
---

# verify new

## Sub-features

- `aletha verify new <app> [--root <dir>]` writes the skeleton of a `verify-<app>` skill to
  `<root>/.agents/skills/verify-<app>/` (`--root` defaults to the working directory) and prints
  `created: .agents/skills/verify-<app> (3 files)`, exit 0.
- The skeleton: `SKILL.md` (frontmatter `name: verify-<app>`, a placeholder `description`, the six
  sections `Launch`, `Doctor`, `Drive`, `Evidence`, `Cleanup`, `Helpers`, each with one
  angle-bracket placeholder line and, where they are the same in every repo, the `aletha verify`,
  `aletha evidence run` and `aletha evidence artifacts` commands in inline code (#766: the
  `Evidence` section names the pair, with a fixed `--name` per file)); `app.mjs`, whose `doctor`
  and `launch` fail with `app.mjs is not written yet: write doctor and launch for this app`;
  `features/README.md`
  with the map format, the placeholder rule (the lint finds placeholders only outside code; the
  README asks to keep a marker in inline code or a code block only where it stands for any value),
  the sentence that the folder is the list, `aletha verify list`, the rule that only
  `aletha verify drive <id> --record` sets `verified`, and "Adding a feature", without a table or a
  line per feature; and an empty `drivers/`.
- The skeleton is a draft on purpose: `aletha verify lint` on it exits 1 with the missing feature
  map and one placeholder finding for the description and for each section, which is the list of
  what the generator skill has to write. It writes no feature map, so nothing is `verified`.
- Refusals, each one line `verify new: <reason>`, exit 1, nothing written: an `<app>` that is not
  kebab-case of lowercase letters and digits or longer than 57 characters; a `--root` that is no
  folder; `.agents/skills/verify-<app>` existing (a broken symlink of that name too); and a build
  without the template folder, which is read next to the command's source.
- Local mode (#927): without `--root`, in a work tree whose state root is its local folder
  (`docs/architecture/local-mode.md`), the skeleton goes to `<local folder>/.agents/skills/verify-<app>/`
  and `created:` and the refusal of an existing folder name it by its absolute path; the work tree
  stays unchanged. A relative `ALETHA_HOME` there is refused with its line. `--root`, and a work
  tree that holds `.aletha/policy.json`, behave as before.
- An IO error (a file where `.agents/skills` belongs, a folder that may not be written) is one
  line `verify new: cannot write .agents/skills/verify-<app>: <reason>`, exit 1; what the command
  had created by then is removed again.

## How to get to it (user POV)

From the root of the app's repository run `aletha verify new <app>`. During development the command
is `node packages/cli/src/bin.ts verify new <app>`. A user sees the `created:` line and the new
folder, then runs `aletha verify lint .agents/skills/verify-<app>` to see what is left to write.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs verify-new`. It copies
`fixtures/verify-skill/app/` into a temp dir and scaffolds `verify-demo` there. It asserts the
exact `created:` line and the skeleton's entries (`app.mjs` under that name, an empty `drivers/`,
no table line in the README); the lint of the fresh skeleton with the missing map, the seven
placeholder lines and the count; that `verify list` refuses it; and the exact refusals of an
existing folder (the skeleton unchanged), a name that is not kebab-case and a missing root. Then
it fills the skeleton in as the generator would (the angle brackets of `SKILL.md` removed, the
fixture skill's map and driver copied in as `counter` and `second`) and asserts the exact ok line
of `verify lint` with `0 verified`, both maps as `draft` from `verify list`, the refusal by
`--require-verified`, and that `verify doctor` fails with the scaffolded `app.mjs`'s message. Last
it scaffolds a second skill through `--root`. In local mode it makes a temp git repository of the
fixture app and its local folder by hand (a policy under a temp `ALETHA_HOME`), and asserts the
exact `created:` line with the absolute path, the skeleton's entries there, an empty
`git status --porcelain`, the refusal of a second scaffold naming that path, and that
`verify list` finds the skeleton there and refuses its eight findings; then `verify install` puts
the generator next to it (`installed:` with the absolute path, the repository still clean), and a
relative `ALETHA_HOME` is refused with its line. The temp home shows as `<home>` in the
transcript.

## Gotchas

- The template is data: `template/verify-app/app.mjs.txt` is stored without a code extension,
  because the gate's `dead-code` check reports a `.mjs` under `packages/` that no entry point
  reaches; a template file ending in `.txt` is written without that suffix.
- Every `<app>` in a template file becomes the app's name. Any other angle-bracket marker outside
  code stays a placeholder that `verify lint` reports; inside inline code (`<feature>`, `<id>`) it
  is command syntax and passes.
- The driver's expected placeholder lines are line numbers of the template's `SKILL.md`: an edit
  there means driving again and adjusting them, and the same list in `new.test.ts`.
- The bundle `tools/vendor/aletha.mjs` does not carry the template folder, so `verify new` from a
  promoted bundle is refused with `no template at <dir>`; shipping templates is the publishable
  build's job (#30). The drive runs from sources and does not show that case; `new.test.ts` does,
  with a template folder that does not exist. The IO error is in `new.test.ts` only as well: its
  reason is the system's message with an absolute temp path, which a transcript must not hold.
- `created:` names the folder relative to `--root`, not to the working directory; in local mode
  by its absolute path, since the local folder is no folder the user works in.
