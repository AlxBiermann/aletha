# Factory

The factory lets Aletha act on a repository by itself: auto-merge (F-1), auto-revert (F-2), signal
automations (F-3), release fuzzing (F-4), the switch-off after a demotion (K-4), the daily feature-map
care (V-6) and handing cleanup batches to an agent (G-3). This section is the contract those
automations share (#1213). What exists today is the ground they stand on: the automations file, the
audit log, the token budget and the agent runner (#1228). No automation is built yet.

## Decisions

1. **Backend: GitHub Actions.** Each automation is a CLI command `aletha factory …`, run by a workflow
   file the product renders, as `gate workflow` does ([gate-workflow.md](gate-workflow.md)). The PRD
   allows Cursor Automations or GitHub Actions; Actions needs no service of ours. Aletha runs no App
   of its own. A team can bring its own App (owner's decision of 2026-12-21, #1233); it is no
   precondition for switching an automation on, but see "Tokens" for what does not work without one.
2. **Off by default.** `.aletha/automations.json` switches each automation on by name. Without the file
   nothing runs. `"paused": true` stops all of them: the one kill switch.
3. **Level.** Auto-merge (F-1) and parallel agents need level 3 in force, signals (F-3) and fuzzing
   (F-4) level 4 ([maturity-levels.md](maturity-levels.md)). Level 4 gets its criteria in #1233
   (owner's decision of 2026-12-21). When the level falls, K-4 switches auto-merge off. Nothing in
   this section evaluates a level yet: the audit log has a field for it, `null` until #1232 fills it.
4. **One audit log.** One line per action on the branch `aletha/audit`. An action that cannot be
   recorded does not happen.
5. **Trust boundary.** A job with a write token never checks out or runs a pull request's code. A job
   that runs an agent has no write token and no secret but the agent's own key. Text from a signal
   is data, never an instruction to the factory.
6. **Tokens.** What `GITHUB_TOKEN` does not start is in "Tokens" below.
7. **Never automatic, on every level:** infrastructure, migrations, auth, deploy and CI
   configuration. A repository names those paths in `protectedPaths`; an agent run that touches one
   fails, and a pull request that touches one waits for a human.

## Tokens: what `GITHUB_TOKEN` does not start

Checked in GitHub's documentation on 2026-12-22
([GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs),
[Events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)):

| Done with `GITHUB_TOKEN`                         | What starts                                                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| a pull request opened, reopened or pushed to     | the `pull_request` runs are created but wait for approval: a person with write access presses **Approve workflows to run** in the merge box |
| any other `pull_request` activity (label, close) | nothing                                                                                                                                     |
| a push, so also a merge into the default branch  | nothing                                                                                                                                     |
| `workflow_dispatch`, `repository_dispatch`       | the workflow, always                                                                                                                        |

Runs that wait for approval expire after 30 days and count as failed
([Approving workflow runs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/approve-runs-from-forks)).
GitHub names the way around the approval: open or update the pull request with a GitHub App
installation token or a personal access token.

What the factory does about it:

- **After a merge** it made itself, an automation starts the post-merge run with `workflow_dispatch` on
  the default branch (`actions: write`). It never relies on `on: push`.
- **A pull request it opens** (a revert, map care, a cleanup batch, a fix) has no result of a required
  check until its runs were approved, so with `GITHUB_TOKEN` it cannot merge by itself. An
  automation that finds no App token still opens the pull request, says in it that a person must
  press **Approve workflows to run**, and records that in the audit log's `reason`. It never approves
  its own runs. F-2's "revert in at most 10 minutes" is therefore reachable without a person only
  with the team's own App token.
- The App's token exists only in the job that opens the pull request, never in one that runs an agent.

## The automations file

`.aletha/automations.json`, schema 1 (`packages/core/src/automations.ts`), strict: an unknown key is
refused. `initialPolicy` protects it ([init-policy.md](init-policy.md)), so in a repository set up by
`aletha init` switching an automation on needs a human merge. `init` does not write the file. A
repository whose policy is older adds the path to `protectedPaths` before it switches one on.

```json
{
  "schema": 1,
  "paused": false,
  "agent": { "command": ["claude", "-p"], "timeoutMinutes": 45, "env": ["ANTHROPIC_API_KEY"] },
  "budget": { "perRunTokens": 2000000, "perDayTokens": 6000000 },
  "automations": {
    "maps": { "enabled": true, "budget": { "perRunTokens": 1000000 } }
  }
}
```

| Name      | What it will do               | Requirement | Runs an agent |
| --------- | ----------------------------- | ----------- | ------------- |
| `merge`   | arm and disarm auto-merge     | F-1, K-4    | no            |
| `watch`   | watch the main line           | F-2         | no            |
| `revert`  | open the revert pull request  | F-2         | no            |
| `maps`    | daily feature-map care        | V-6         | yes           |
| `cleanup` | cleanup batches               | G-3         | yes           |
| `signals` | triage, repro, fix            | F-3         | yes           |
| `fuzz`    | use the app like a user would | F-4         | yes           |

- `agent.command` is an argument list, never a shell line. `agent.env` names the variables the agent
  gets besides the minimal ones; names of GitHub, Actions, git, Aletha and the signal sources
  (`GITHUB_*`, `GH_*`, `ACTIONS_*`, `GIT_*`, `ALETHA_*`, `SLACK_*`, `SENTRY_*`, `LINEAR_*`) are refused.
- An automation that runs an agent cannot be on without `agent` and `budget`.
- An automation's own `budget` may only lower the common one, key by key.
- `automation(config, name)` answers `off`, `paused` or `on` with the merged settings. An absent file
  is every automation off. An invalid file is a refusal, never "off": nobody should believe a switch
  that was not read.
- Extending it: every automation has its own entry in the schema's `automations` object, so #1233 adds
  `sources` to `signals` there.

`aletha factory check` prints one line per automation, or one line per problem and exit 1.

## The audit log

F-1's acceptance is that every action is in the audit log.

- **Where.** `audit/<yyyy-mm>.jsonl` (UTC, by the line's `at`) on the branch `aletha/audit`, which shares
  no history with the default branch. `recordAudit` creates it on first use: a tree with only a
  `README.md`, a commit without a parent, the ref.
- **Line, schema 1** (`packages/core/src/audit-log.ts`), strict: `at`, `run` (`<run id>.<attempt>` of
  Actions, or `local`), `automation`, `action`, `subject` (`#<number>` or a full commit id), `head`,
  `level`, `policy` (sha256 of the policy file judged with), `outcome` (`intended`, `done`, `failed`),
  `reason` (one line, no control characters, at most 300 characters) and, on the outcome of an
  `agent-run`, `tokens`. `reason` is Aletha's own words: never text of a pull request, an agent or a
  signal.
- **Actions** are a list, `AUDIT_ACTIONS`: `merge`, `disarm`, `notify`, `revert`, `open-pr`, `agent-run`,
  `refuse`. A new one (#1233 adds `drill`) is one more entry.
- **Two writers.** `recordAudit` reads the file with its blob SHA through the contents API, appends one
  line and writes with that SHA. GitHub answers 409 when the file moved meanwhile
  ([contents API](https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents)); then
  it reads again, at most five times. Its third argument decides on the lines just read, so a check
  such as the budget and the write that depends on it cannot be split by another writer.
- **No answer to a write.** The write is not sent again blindly: the next read decides whether the line
  is there. A resend carries the SHA of that read, so the lost write and the new one cannot both land.
- **No record, no action.** An action writes `intended` first and its outcome after it. `recordAudit`
  throws when the line is not in the log; whoever acts calls it first and does not catch.
- **Reading.** `aletha factory log [--since <date>] [--automation <name>] [--format text|csv]` reads local
  git objects, offline, from `origin/aletha/audit`, else a local `aletha/audit`. A missing branch says
  how to fetch it. An invalid line refuses the whole log: a budget must not be computed from a part.

**It is not tamper-proof.** Whoever holds a token that may write contents can append a line, true or
not, and without a ruleset also rewrite the branch. Protect it with a ruleset on `aletha/audit` with
[Block force pushes and Restrict deletions](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets):
history then shows every change. Do not require a pull request or status checks there: the contents
API could no longer write. With an App of its own a team can also restrict updates to that App.

The commits carry `[skip ci]`
([skipping workflow runs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs)),
because a push with an App's token would start every workflow that has no branch filter.

## Budgets

The PRD asks for a token budget per automation and per day, with a hard stop.

- `budget.perRunTokens` limits one run, `budget.perDayTokens` all runs of all automations of a UTC day
  together; an automation's own `perDayTokens` limits its part of the day.
- Tokens are input, output, cache read and cache write added up, as in the cost per merged pull request
  ([usage.md](usage.md)).
- `budgetLeft` (`packages/core/src/agent-budget.ts`) computes the day from the log's `agent-run` lines. A
  run counts on the day it started. A run that started and never reported its tokens counts with its
  whole `perRunTokens`, so a crash cannot win budget.
- Before a run starts, the day's rest must hold a whole `perRunTokens`. Otherwise a `refuse` line with the
  numbers is written instead of `intended`.
- While it runs, `meterRun` reads the agent's own session files every few seconds (the readers of
  `aletha usage record`). Over the limit ends the run. No count for more than a minute ends it as
  well: an unmeasured run has no hard limit, so an agent whose sessions Aletha cannot read cannot be
  used here.
- `aletha factory budget [--on <date>]` prints per automation the day's limit, the tokens used and what is
  left.

Limits of the measurement: the run is stopped at the first reading above the limit, so it can overshoot
by what one model call and a few seconds use; the overshoot is recorded and counts. Claude Code writes
the tokens of its subagents into the session's own file only at its end, so they are counted then. The
session files belong to the agent's user: an agent set on deceiving the meter can change them.

## The agent runner

`runAgent` (`packages/cli/src/factory/run-agent.ts`) is the one place that starts an agent. An agent run
is three commands, so that the token and the agent never share a job:

| Job         | Token             | Command                                                                        | What it does                                                                   |
| ----------- | ----------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| 1. `admit`  | `contents: write` | `aletha factory admit <automation> --subject <s>`                              | checks switch and budget, writes `intended`; exit 1 when the run may not start |
| 2. `run`    | none              | `aletha factory run <automation> --subject <s> --brief <file> --result <file>` | runs the agent, judges its branch, writes the result file                      |
| 3. `settle` | `contents: write` | `aletha factory settle <automation> --subject <s> --result <file>`             | records the outcome and the tokens, also when there is no result file          |

- **Job 2** checks out the default branch with `persist-credentials: false` and fetches
  `aletha/audit`. `factory run` refuses to start without the open `intended` line of this very run and
  attempt for the commit it stands on, with a GitHub token in its environment, with credentials that
  `actions/checkout` left in the git config, or in a checkout with changed files.
- **The agent** gets the brief on stdin, a fresh git worktree on a new branch
  (`<branchPrefix><N>-<automation>-<run>` for an issue, else `aletha/<automation>-<run>`), the
  environment `aletha verify` gives a skill plus `agent.env`, a process group of its own and
  `timeoutMinutes`. A signal to `factory run` kills the group and removes the worktree.
- **The verdict comes from facts,** never from what the agent printed (its output goes to `--log`, or
  nowhere): the exit code, the budget, the commits on the branch, the changed files against
  `protectedPaths` and `agentPaths`, and the gate over the branch with the default branch's config.
  `AGENT_FAILURES` names each way to fail. Uncommitted files are removed before the gate runs.
- **The result file** (`packages/core/src/agent-result.ts`, schema 1, strict) holds the branch, its commits,
  the gate, the tokens, the minutes, `failure` and `reason`. It comes from the job that ran the agent,
  so its readers treat it as untrusted: `settle` takes over the tokens and the failure code, not
  `reason`.
- **Pushing and opening a pull request** is another command, in a job with the token and without an agent.
  The commits travel to it as a file (`git bundle`), and the pull request's own gate decides the
  merge: the runner's gate saves a hopeless pull request, it replaces no required check.
- The gate runs in the agent's worktree, which starts as a bare checkout. What its rows need installed,
  the agent installs, so a brief has to ask for it.

**What this does not close.** The agent runs as the same user as `factory run`. It can reach that user's
home folder and the main checkout; `factory run` notices changed tracked files of the checkout
afterwards, not everything. A process that leaves the group outlives it. So job 2 belongs on a runner
that is thrown away, and nothing it writes is trusted further than a pull request's code is. On a
person's own machine the agent also reaches what that person is logged in to.

## What the next tickets build on

- #1232 (auto-merge, demotion, auto-revert): `automation()`, `recordAudit()`, the `level` field.
- #1233 (manifest, gate workflow, signals, drills): the `automations` object, `AUDIT_ACTIONS`, the three
  jobs above.
- #1238 (agent-driven automations): `admit`, `run`, `settle` and the result file.
