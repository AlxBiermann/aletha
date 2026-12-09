---
covers:
  - "packages/core/src/skill*"
  - "packages/cli/src/skills/**"
  - "fixtures/skills/**"
last_verified: 2026-12-09
status: verified
---

# skills lint

## Sub-features

- Without an argument, lints every skill folder of the repository's `.agents/skills` (the
  repository is the git work tree around the working directory, else the working directory); with
  a directory argument, the skill folders of that directory. No `.agents/skills` at all passes with
  `skills ok: no .agents/skills directory`; a missing directory named on the command line is
  refused.
- `--root <dir>` (#559) names the repository instead of the git work tree: its `.agents/skills`
  is the default directory, a directory argument must lie inside it, and paths are printed
  relative to it. The built-in `aletha/skills` of `gate run` passes `--root .`, so under
  `gate run --root` the judged folder's skills are linted, also when it is a plain folder inside
  another repository. A `--root` that is no folder is refused
  (`cannot read --root <dir>: no such folder`). Without `--root` nothing changes.
- Local mode (#927): without a directory and without `--root`, in a work tree whose state root is
  its local folder (`docs/architecture/local-mode.md`), the local folder's `.agents/skills` is
  linted, from anywhere in the work tree. Paths are printed absolute, and a skill or link that
  leads out of the local folder is refused as one out of the repository. A relative
  `ALETHA_HOME` there is refused with its line. A directory argument, `--root`, and a work tree
  that holds `.aletha/policy.json` behave as before.
- Rules, in the words of Stage 0's former check, which the gate row keeps since #599 as the
  built-in `aletha/skills`: a folder holds `SKILL.md`; its
  frontmatter has a `name` that is lowercase kebab-case, at most 64 characters and equal to the
  folder name, and a `description` of 1 to 1024 characters that says "Use when"; the body has at
  most 500 lines. A frontmatter the parser rejects (missing, not closed, an unsupported line, a
  duplicate key, a quoted value with text after its closing quote or an escape JSON does not
  know, a value starting with a YAML indicator, a flow list `[a, b]` among them (#594)) is
  reported with its line; a quoted value may be followed by a ` # comment` (#567). A description
  that is only a comment (`description: # Use when asked.`) is empty and refused as missing, as
  Stage 0 refuses it (#606, `invalid/description--comment-only`).
- Prints one `<file>: <message>` line per finding, skill folders by name and each folder's findings
  in rule order, then a count, and exits 1; prints `skills ok: N skill(s)` and exits 0 otherwise.
  It writes nothing.
- Symlinks: paths are shown relative to the repository after resolving links, so `.claude/skills`
  (a link to `.agents/skills`) reports `.agents/skills/…`; a skill folder linking to a folder linted
  already is not linted twice; a directory, skill folder or `SKILL.md` whose link leads out of the
  repository is refused and never read; a link that does not resolve is reported, also when it is
  on the path to the default `.agents/skills` (`.agents` or `.agents/skills` itself). A `SKILL.md`
  that is a folder is reported, not read.

## How to get to it (user POV)

From the repository run `aletha skills lint`, or `aletha skills lint .claude/skills` for a linked
directory, or `aletha skills lint --root <dir>` for the skills of another folder. During
development the command is `node packages/cli/src/bin.ts skills lint`. A user sees one
`skills ok` line, or one line per problem naming the file, the rule and its fix.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs skills-lint`. It builds a temp
repository whose `.agents/skills` is a copy of `fixtures/skills/cases/valid/several/`, with
`.claude/skills` linking to it and a folder link `alpha-alias` to `alpha`, and asserts the exact
output `skills ok: 2 skill(s)` for the default directory and for `.claude/skills`. It then adds the
shared case `invalid/name--folder` (folder `correct`, name `corrected`) and a link `outside` to
`../../..` and asserts both refusals in Stage 0's words with exit 1. Then it makes another such
repository a git work tree with the case `invalid/name--folder` in a subfolder `sub/`, and asserts
that `skills lint` run in `sub/` still passes on the git root's skills, while
`skills lint --root .` there refuses the subfolder's skill with its path relative to `sub/`.
Last, it lints a copy of every shared case under `fixtures/skills/cases/invalid/` and asserts the
exact output: the lines of its `expected.txt` and the count line.

## Gotchas

- The frontmatter is read by the parser `map lint` and `verify lint` use, a YAML subset, with flow
  lists off (`readFrontmatter(text, { flowLists: false })`). Stage 0's own line reader of a
  smaller subset judged the gate row until #599; the product refuses what it refused at a
  value's start (#594) and a description that is only a comment (#606), and reads what it could
  not: block-scalar descriptions, indented lines, a `- item` line without indent under an empty
  key. The cases README lists the former differences on the shared cases. A refused quoted
  value keeps its text as written and the rules apply to it too, so a refused `name` adds the
  kebab-case and folder-name findings.
- An empty `.agents/skills` passes with `skills ok: 0 skill(s)`, as Stage 0's `0 skills ok` did;
  the swap of the gate row (#599) keeps that verdict.
- The body may hold placeholders and any sections: unlike a feature map, a skill's body is free.
- `verify lint` checks a `verify-<app>` skill's `name` and `description` with the same rules and
  words (`skillFrontmatterRules` in `packages/core/src/skill.ts`), at the key's line: a change to
  them drifts `verify-lint` too, whose drive asserts two of the messages.
