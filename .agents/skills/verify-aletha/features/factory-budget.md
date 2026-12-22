---
covers:
  - "packages/core/src/agent-budget*"
  - "packages/cli/src/factory/budget.ts"
  - "packages/cli/src/factory/meter*"
last_verified: 2026-12-22
status: verified
---

# factory budget

## Sub-features

- `aletha factory budget [--on <date>]` prints, for each automation that runs an agent, the day's limit, the tokens its runs used and what is left, on a UTC day (default: today), from the audit log in the local clone.
- `budget.perDayTokens` is one day for all automations together; an automation's own `perDayTokens` limits its part. The line says so when the common day leaves less than the automation's own.
- A run counts on the day it started, also when it ended in the next month. A run that never reported its tokens counts with its whole `perRunTokens`.
- Without a budget in the file, without the log, or with an invalid line in it, the command prints no number and exits 1.
- While an agent runs, the meter adds up input, output, cache read and cache write tokens of its session files. Over `perRunTokens` ends the run; so does more than a minute without a count, which a session file that cannot be read is too.

## How to get to it (user POV)

`git fetch origin aletha/audit:refs/remotes/origin/aletha/audit`, then `aletha factory budget`. During development the command is `node packages/cli/src/bin.ts factory budget`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-budget`. In a scratch repository it asserts the refusals without a budget and without a log, then writes a log of four runs over two months to a local branch `aletha/audit` and asserts the whole output for 2026-12-31 (700 tokens reported, 1000 for a run that never reported, 3500 for a run that ended after midnight), then the refusal of a log with a line that is not JSON.

## Gotchas

- The meter is not part of this drive: `factory-run` drives a run over its limit and one nobody can measure, and `packages/cli/src/factory/meter.test.ts` the watch itself on a clock of its own.
- The log is as old as the last fetch. `factory admit` checks the budget on the log as GitHub has it.
- Claude Code writes its subagents' tokens into the session file only when the session ends, so they are counted then.
