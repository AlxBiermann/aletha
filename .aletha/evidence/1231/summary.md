## Summary

You asked for the open parts of the guardrails and the correction loop that a user's repository still lacked. `aletha init` now writes Electron's process boundaries with their gate check, and a table in `AGENTS.md` that says what enforces each rule; the gate keeps that table true and queues every rule nothing enforces. `aletha ratchet packets` cuts a baseline of old violations into small tasks for agents. `aletha correct session` turns one Claude Code, omp or Codex session you name into the private form the local analysis reads. Cursor is refused with the reason: its chats are in an undocumented database.

## Changes

- `aletha gate boundaries` prints a dependency-cruiser config that needs no Aletha package and makes an import that resolves nowhere an error; `init` writes it with the row `boundaries` where it can tell an Electron app's folders, else a next step names the command.
- `aletha ratchet packets` (text, JSON or task files): at most 10 violations and 5 files of one folder, busiest files first, with an id that stays while the files do.
- `aletha correct table --write|--check` keeps the block in `AGENTS.md`, marks a rule without a real enforcer `**none**` and queues it once.
- The gate has the built-in check `aletha/rule-table`; `init` plans it with the table, `update` names it as missing where the table is there without it.
- A new `AGENTS.md` says how to work with the rules; an existing one is never touched.
- `aletha correct session --opt-in` keeps what the person typed and the answer before it, replaces secrets of a known shape, and writes a file only you can read.
- `aletha correct propose` names `correct table --write` where the table is in use; the PRD's status table has G-1, L-3 and L-4 as built.

## After merge

none

## Risks and deviations

- P2 changed: a fixed file changes only its own packet, except that two halves of a folder that then fit into one packet become one. Under both limits the first wording cannot always hold.
- Of the agent's texts, `correct session` keeps only the last one before each turn of the person. The ticket says "the visible text"; the analysis reads no other one, so less private text is written.
- Redaction finds secrets with a known shape only. The help, the docs and the feature map say so.
- In a turn over 1,048,576 characters that another `--redact` pattern then shrinks, the first words of a `--redact` match of several words can stay (#1274).
- The session formats are the harnesses' own and carry no promise. `docs/architecture/correction-loop.md` names the versions; Codex's older shape was read from its source, not from files. A format without a typed turn is refused.
- The `boundaries` row cannot see a `.vue` or `.svelte` file among readable ones while its compiler is missing, a script an `.html` file loads, or a path put together at run time. An alias only the bundler knows is red until a tsconfig holds it. So is a package that does not resolve and that only a workspace's own `package.json` names, not the root's.
- "Enforced" means that the named check, job, hook or file exists, not that it tests the rule.
- A repository set up by an older version whose own `AGENTS.md` differs needs one more `aletha update` after adding a gate row by hand, because the text names the rows.
- This repository's own table and its check stay as they are; the docs say what moving them needs.
- `tools/lib/bundle-callers.test.mjs`, `docs/prd.md` and `docs/site/cli.html` are protected, so this pull request waits for you.
- Reviewed under the two-pass rule for batches (orchestrator's decision of 2026-12-22): one full review, then only the changes since.

## Untested until merge

- The row `boundaries` ran with this repository's dependency-cruiser, not with a fresh npm install in an Electron app.
- `aletha correct session` was tested with synthetic sessions only, since no real session may be test input.
