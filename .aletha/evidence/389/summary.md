## Summary

The ticket asked for `trellis skills lint`, the product's twin of the Stage 0 gate check `skills`, so
that the `skills` row of `.trellis/gate.json` can later run the product (#390, #398). The command
checks every skill folder of the repository's `.agents/skills` with Stage 0's rules and in Stage 0's
words, prints one line per problem and exits 1, or prints `skills ok: N skill(s)`. Shared case
folders under `fixtures/skills/cases/` run through both Stage 0 and the product in one test, so the
two cannot drift while both exist.

## Changes

- `packages/core/src/skill.ts`: the skill rules defined once (name kebab-case, at most 64 characters, equal to the folder; description 1 to 1024 characters with "Use when"; body at most 500 lines; missing `SKILL.md`), in Stage 0's words. The frontmatter is read by core's existing parser (the one `map lint` and `verify lint` use); a frontmatter it rejects is reported with its line.
- `trellis skills lint [dir]` (`packages/cli/src/skills/`): default the repository's `.agents/skills`; paths shown after resolving links, so `.claude/skills` reports `.agents/skills/…` and nothing is linted twice; a link out of the repository is refused and never read; it writes nothing.
- `fixtures/skills/cases/`: 4 valid and 13 invalid case folders, each invalid one named after the rule it breaks, with the exact expected lines; the README lists the 6 cases where Stage 0 differs today and which side is right.
- Feature map and driver `skills-lint`; the module map's Verify row names the command.

## After merge

none

## Risks and deviations

- Two definitions of the name and description rules exist until #427 merges: `trellis verify lint` keeps its own messages in `packages/core/src/verify-skill.ts`. Moving it now would have collided with #369 and the V-1 chain working in `verify-skill*`; #427 also replaces this ticket's indirect use of the parser (through `lintMarkdownContract`, keeping only the frontmatter findings) by a direct `readFrontmatter` export.
- Stage 0 and the product differ on 6 shared cases, all listed in `fixtures/skills/cases/README.md`: the product accepts a folded (`>`) or literal (`|`) description Stage 0 refuses; it refuses a `# Use when` YAML comment and a duplicate key that Stage 0 accepts (#428 fixes Stage 0); and it words a missing or broken frontmatter as the shared parser does. When #398 swaps the gate row, block-scalar descriptions become accepted; their length and "Use when" are still checked. An empty `.agents/skills` passes in both, as before.
- The ticket was tightened before `start`: shared cases are case folders instead of one `cases.json`, and P6 (links not linted twice) and P7 (a link out of the repository refused) were added; the static gate moved to P8.

## Untested until merge

- The tests and the driver create symlinks in temp folders and call `git rev-parse`; they ran on macOS only. The Linux runner of `gate-exec` will be the first to run them there.
