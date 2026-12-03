## Summary

The gate row `skills` now runs the product's built-in `aletha/skills` instead of Stage 0's own skills check, which is deleted along with its test. Before the swap I compared the old and new rows on 33 cases (32 planted defects and a clean tree), each run locally and in CI's layout (`base/` judges `pr/`). Every case the ticket names gives the same exit code on both rows; six other cases differ. In four of them the built-in is green and Stage 0 was red, which the ticket's stop rule covers. The owner chose in the session to accept them (see Risks). After this merge the gate accepts in a `SKILL.md` a block-scalar `description` (`>`, `|`, `>-`) and a `- item` line without indent under an empty key. It refuses an indicator in an indented line and a key that starts with a digit. No skill in this repo uses any of these forms. Stage 0's `CHECKS` now holds only `evidence` (#403).

## Changes

- `.aletha/gate.json`: the row is `{ "id": "skills", "use": "aletha/skills", "fix": "correct the SKILL.md frontmatter" }`, keeping Stage 0's fix text.
- `tools/gate/run.mjs`: `skills` leaves `CHECKS`. `tools/gate/checks/skills.mjs`, its test and their `.aletha/baseline.json` entries are deleted.
- `tools/gate/gate-json.test.mjs` lists `skills` as swapped, pinned whole, with rejecting cases: back as a Stage 0 row, back in `CHECKS`, removed from the config, and without its fix. The Stage 0 row cases now use `evidence`, the one Stage 0 row left; so do `run.test.mjs`, `run-report.test.mjs` and the product's `run.test.ts`.
- `packages/cli/src/skills/skills-cases.test.ts` runs only the product, and the seven `stage0.txt` files are deleted. `fixtures/skills/cases/README.md` says where each rejecting case of the deleted test lives now and lists the former differences. Two of those rejecting cases had no product case, so they get one each: `invalid/frontmatter--key-without-space` and `invalid/frontmatter--indented-line`.
- `run-builtin.test.ts` drops its byte-for-byte comparison with Stage 0's `skills`.
- Docs (`self-hosting.md`, `gate.md`, `one-command.md`) and the feature maps `gate-run` and `skills-lint` describe the swap. Both maps were driven green.

## After merge

none

## Risks and deviations

- **Same exit code on both rows, locally and in CI's layout:**
  - `name: corrected`, a name not in kebab-case, a name that is too long
  - a description without "Use when", one that is too long, one that is only a comment
  - no frontmatter, an unclosed frontmatter, a body over 500 lines, a missing `SKILL.md`
  - a duplicate key, an indented line below a one-line value
  - `license: [a, b]` and the eight indicator forms
  - text after a closing quote, an unclosed quote, a control character in double quotes
  - a key without a space after its colon, a nested value that is only a comment
  - a clean tree
- **Stop-rule hits, accepted by the owner in the session:** in each the built-in reads valid YAML that Stage 0's line reader could not.
  - A folded (`>`), literal (`|`) or `>-` block-scalar description: Stage 0 red, built-in green.
  - A `- item` line without indent under an empty key: Stage 0 red, built-in green.

  The other way round, built-in red and Stage 0 green (stricter, so no stop): an indicator in an indented line, and a key that starts with a digit.

  An earlier hit, `description: # Use when asked.`, was fixed in the product (#606) and promoted (#607) before this branch.
- **Stale comments in `packages/`** that name `tools/gate/checks/skills.mjs` as existing:
  - `packages/core/src/skill.ts:4-7` sits in a JSDoc block the bundler keeps in `tools/vendor/aletha.mjs`. Changing it would make `pnpm promote --check` report the bundle out of date, so it stays until the next promote.
  - `packages/core/src/feature-map-scalar.ts:3` is a `//` comment the bundle drops. It is outside this ticket's Scope and editing it would drift three feature maps, so it stays too.
- **Outside the Scope list:** `.aletha/baseline.json`, which only loses the two entries of the deleted file.

## Untested until merge

Since #387 CI judges a pull request with `main`'s gate config, so this PR is still judged by Stage 0's row. The new row first judges the pull requests after this one. P2–P4 prove it locally in CI's layout.
