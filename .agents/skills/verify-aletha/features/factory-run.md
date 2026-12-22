---
covers:
  - "packages/core/src/agent-result*"
    - "packages/cli/src/factory/run.ts"
  - "packages/cli/src/factory/credentials.ts"
  - "packages/cli/src/factory/run-agent*"
  - "fixtures/factory/agent/**"
last_verified: 2026-12-22
status: verified
---

# factory run

## Sub-features

- `aletha factory run <automation> --subject <s> --brief <file> --result <file> [--log <file>]` starts the agent of `.aletha/automations.json` in a fresh git worktree on a new branch, with the brief on stdin, and judges what it committed. Exit 0 when the branch passed.
- The branch is `<branchPrefix><N>-<automation>-<run>` for an issue, else `aletha/<automation>-<run>`. It stays in the repository when it has commits; the worktree never does.
- The agent's environment is the one `aletha verify` gives a skill, the variables `agent.env` names, and a git identity `aletha <automation>`.
- Nothing starts without an open `intended` line of this run, automation, subject and commit in the fetched audit log. A line starts one run (the ref `refs/aletha/admissions/<hash>` marks it as used), and a local one only on its own UTC day.
- Nothing starts with a token of GitHub or Actions or a `SLACK_*`, `SENTRY_*` or `LINEAR_*` variable set; with a credential in the git config (`http.extraheader`, a URL with a user name or password, the repository's `core.sshCommand` or `credential.helper`); in a checkout with changed tracked files or an unusable gate config; or when `--result` or `--log` cannot be written. Exit 1, one line why without the value, no result file.
- `--log` keeps the first 10 MiB of the agent's output. It can hold the agent's key: do not upload it unredacted.
- The run fails with the first of: `not-started`, `budget-spent`, `timeout`, `unmeasured`, `exit-code`, `checkout-changed`, `rewritten`, `no-commit`, `protected-path`, `gate-red`, whatever the agent printed.
- The gate is the checkout's, run over the branch as committed: what the agent left uncommitted is removed first.
- SIGINT, SIGTERM and SIGHUP kill the agent's whole process group and remove the worktree.
- The result file holds branch, commits, gate, tokens, minutes, `failure` and `reason`.

## How to get to it (user POV)

It is the middle one of three jobs in a workflow, the one without a token (`docs/architecture/factory.md`, "The agent runner"): `aletha factory admit`, fetch `aletha/audit`, `aletha factory run`, `aletha factory settle`. During development the command is `node packages/cli/src/bin.ts factory run`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-run`. The agent is `fixtures/factory/agent/agent.mjs`, a script that commits, writes a session file with token counts and always prints that the gate is green. In a scratch repository with a home and temp folder of its own the drive asserts: no start without the log, no start with a token or with one in a remote URL, an admitted run that passes (brief and variable names read back from its commit, gate and tokens from the result file), no second run on the same admission, and six runs that fail: a red gate, a protected file, one hidden with `git replace`, no commit, a spent budget, no measurement. After each run no worktree and no temp folder is left.

## Gotchas

- No model and no real harness runs in the drive or the tests. What Claude Code or omp do under this runner is untested.
- The worktree is a bare checkout: what the gate's rows need installed, the agent has to install.
- The agent runs as the caller's user and can reach that user's home folder. Run it on a machine that is thrown away.
- The timeout, the kill of a running agent over its budget and the signal are in `packages/cli/src/factory/run-agent.test.ts`: they need a clock the drive does not have.
