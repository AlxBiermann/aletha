---
covers:
  - "packages/core/src/rule-table*"
  - "packages/core/src/rule-enforcers*"
  - "packages/cli/src/correct/table*"
  - "packages/cli/src/gate/run-rule-table.test.ts"
  - "packages/cli/src/init/setup/rule-table.ts"
last_verified: 2026-12-22
status: verified
---

# correct table

## Sub-features

- `aletha correct table --write` brings the table `Rule | Enforced by` between the lines
  `<!-- aletha:rules -->` and `<!-- /aletha:rules -->` of `AGENTS.md` up to date, and the queue with
  it; `--check` is exit 1 when `--write` would change something. Exactly one of the two is given.
  `--root` names the repository, `--file` another queue. Text outside the block keeps its bytes.
- A person's rows stay. A queue class with a `rule` gets one row, tied by `<!-- class: <name> -->`,
  with the enforcers of its newest rule; the row's text may be edited and stays.
- An enforcer is `gate:<id>` (a check of `.aletha/gate.json`), `ci:<job>` (a job of a workflow),
  `hook:<name>` (a hook a harness file wires) or a file. A row without one that exists is marked
  `**none**` and queued as `rule-without-enforcer` with the source `AGENTS.md: <rule>`. So is a bullet
  under a `## Rules` heading outside the block that names no existing `gate:`, `ci:` or `hook:`.
- The next `--write` closes such an entry when the enforcer is there or the rule is gone, and opens
  it again when the enforcer is lost. An entry a person gave another class stays as it is.
- Refused, exit 1, nothing written: no block, two, a nested one, one without its end, text in it
  that is no row, no regular `AGENTS.md`, an invalid queue or gate config.
- The gate's built-in `aletha/rule-table` runs `--check --root .`; `init` and `update` plan the row
  (maps `init.md`, `update.md`).

## How to get to it (user POV)

`aletha init` writes the block into an `AGENTS.md` it creates; in your own file put the two marker
lines where the table belongs. Then

    aletha correct table --write
    aletha correct table --check

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs correct-table`. In a temp folder it asserts:

- `--check` red for a class without its row and for a bullet without an enforcer, `--write`, then
  `--check` green; the text around the block unchanged, one open queue entry, and a second `--write`
  that changes neither file;
- a row a person adds with `gate:sql`: marked and queued, then unmarked and its entry closed with
  `gate:sql` once the gate has the check, and `gate run --only rule-table` red with
  ``**none** `gate:sql` `` once it is gone again;
- `--write` refused without the block and with a doubled, nested or foreign-text block, both files
  as they were.

## Gotchas

- That an enforcer exists does not show that it tests the rule; a reviewer judges that.
- The table is compared by its cells, not by its padding, so a formatter may lay it out.
- This repository's own `AGENTS.md` has no block: its table is checked by `gate:agents-md`
  (`docs/architecture/correction-loop.md`, "The enforcement table").
