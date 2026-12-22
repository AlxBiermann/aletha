---
covers:
  - "packages/core/src/audit-log*"
  - "packages/cli/src/factory/audit*"
  - "packages/cli/src/factory/admit.ts"
  - "packages/cli/src/factory/log.ts"
last_verified: 2026-12-22
status: verified
---

# factory log

## Sub-features

- The audit log is one JSON line per action in `audit/<yyyy-mm>.jsonl` on the branch `aletha/audit`, written through GitHub's contents API. The first record creates the branch: a commit without a parent that holds a `README.md`.
- `aletha factory admit <automation> --subject <s>` records an agent run before it starts (`intended`), when the automation is on and the day's budget holds a whole run. Without room it writes a `refuse` line with the numbers and exits 1. The check and the write are one step: two runs that race for the last room are not both admitted.
- `aletha factory settle <automation> --subject <s> --result <file>` records how the run ended, with the tokens and the failure code of the result file, never its text. A missing or invalid file, or another run's, is recorded as failed without tokens. Exit 0 once recorded.
- When another writer changed the file first (409), it is read again after a short random wait and the line appended to the new text, at most five times. When a write gets no answer, or one that breaks off, the next read decides whether the line is there: it is written again only when it is not.
- A line that cannot be recorded ends the command with exit 1 and GitHub's last answer, and nothing was admitted.
- `admit` counts a run on the day it started, so it reads the file of the month before as well.
- `aletha factory log [--since <date>] [--automation <name>] [--format text|csv]` prints the log from local git objects, offline: `origin/aletha/audit`, else a local `aletha/audit`. Without the branch it names the `git fetch` to run. One invalid line refuses the whole log, naming file, line and key.
- The repository is `--repo`, else `GITHUB_REPOSITORY`, else the policy's `board.repo`; the token is `GITHUB_TOKEN`, else `GH_TOKEN`, and needs `contents: write`.

- `factory merge`, `factory watch` and `factory revert` write their lines the same way; before a merge it reads this and the last month, and merges nothing over a log nobody can read.

## How to get to it (user POV)

`git fetch origin aletha/audit:refs/remotes/origin/aletha/audit`, then `aletha factory log`. `admit` and `settle` are the first and last job of an agent run in a workflow (`docs/architecture/factory.md`, "The agent runner"). During development the command is `node packages/cli/src/bin.ts factory log`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-log`. It starts a `node:http` stub of the contents and git data API on `127.0.0.1` with a dummy token, and runs the real `admit` and `settle` as an Actions run: the first record creates the branch; another writer's line lands between read and write and both are kept; a 403 admits nothing; a write whose answer is lost is found by the next read and stands once; a day without room is refused with its numbers. After each step it prints and compares the whole log. Then it puts the stub's files on a local branch `aletha/audit` and drives `factory log`: the missing branch, all lines, one automation as CSV, a day without entries, an invalid line.

## Gotchas

- The log is as old as the last fetch; `factory log` never goes online.
- Whoever holds a token that may write contents can append a line or, without a ruleset, rewrite the branch. The log is not tamper-proof (`docs/architecture/factory.md`, "The audit log").
- GitHub sends no content for a file over 1 MB; the text is then read as a blob (tested in `packages/cli/src/factory/audit.test.ts`).
- The stub shows the client's side of the compare-and-swap. That GitHub answers a stale SHA with 409 is from its documentation, not from a run against GitHub.
