---
covers:
  - "packages/core/src/automations*"
  - "packages/cli/src/factory/check*"
  - "packages/cli/src/factory/config.ts"
  - "packages/cli/src/factory/index.ts"
  - "fixtures/factory/automations/**"
last_verified: 2026-12-22
status: verified
---

# factory check

## Sub-features

- Reads `.aletha/automations.json` in the working directory, or the file named as argument, and prints one line per automation (`merge`, `watch`, `revert`, `maps`, `cleanup`, `signals`, `fuzz`): `off`, `paused`, or `on`, with the tokens a run and a day may use when the file has a budget. Exit 0.
- Without the file every automation is off, and the first line says so. Exit 0. A file named as argument must be there: a mistyped path is a refusal, exit 1.
- An automation that is on and whose workflow file (`merge`, `watch`, `revert`) is not in the repository gets one more line that names the file and the command that prints it. Exit 0.
- `"paused": true` pauses everything that is on; what is off stays off.
- An invalid file is a refusal, never off: `automations invalid: <path>`, one indented line per problem that starts with the key, exit 1. A file that is not JSON or cannot be read is one too.
- Refused at their key: an unknown key or automation; a command that is a string or whose one entry holds a blank (a shell line); a time limit over 360 minutes; an automation's own budget above the common one, or without one; a day smaller than one run; `agent` or `budget` missing while `maps`, `cleanup`, `signals` or `fuzz` is on; in `agent.env` a name of GitHub, Actions, git, Aletha or a signal source.
- `initialPolicy` protects the file, so in a repository `aletha init` set up a change to it needs a human merge.

## How to get to it (user POV)

Write `.aletha/automations.json` (example in `docs/architecture/factory.md`, "The automations file") and run `aletha factory check` in the root of the repository. During development the command is `node packages/cli/src/bin.ts factory check`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-check`. In a temp folder it asserts the whole output of: no file; `fixtures/factory/automations/valid.json` (three automations on, `maps` with its lowered budget, `merge` without its workflow); that file with `paused`, passed as argument; `invalid.json` (a shell line as command, an unknown automation), exit 1; that file with only the raised budget left, exit 1; and a named file that is not there, exit 1.

## Gotchas

- A relative path is relative to the working directory, not to the top of the repository.
- The rules that compare keys (a raised budget, a missing agent) run only once every key by itself is valid, so a file can name new problems after the first ones are fixed.
- `on` says what the file switches on. That a workflow file exists does not say that it runs or is the current rendering.
