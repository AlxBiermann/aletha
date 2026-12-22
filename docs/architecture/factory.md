# Factory

The factory lets Aletha act on a repository by itself: auto-merge (F-1), auto-revert (F-2), signal
automations (F-3), release fuzzing (F-4), the switch-off after a demotion (K-4), the daily feature-map
care (V-6) and handing cleanup batches to an agent (G-3). This section is the contract those
automations share (#1213). Built are the ground they stand on (the automations file, the audit log, the
token budget and the agent runner, #1228) and three automations: `merge`, `watch` and `revert` (#1232).
None of them has run on GitHub yet: they are proven against a stub of its API and scratch remotes.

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
   (owner's decision of 2026-12-21). When the level falls, K-4 switches auto-merge off. The
   audit log holds the level in force at each merge; `null` where none was, or none was evaluated.
4. **One audit log.** One line per action on the branch `aletha/audit`. An action that cannot be
   recorded does not happen. Two exceptions: disarming, which only stops something, and telling a person.
   Both happen first and are recorded after.
5. **Trust boundary.** A job with a write token never checks out or runs a pull request's code. A job
   that runs an agent has no write token and no secret but the agent's own key. Text from a signal
   is data, never an instruction to the factory.
6. **Tokens.** What `GITHUB_TOKEN` does not start is in "Tokens" below.
7. **Never automatic, on every level:** infrastructure, migrations, auth, deploy and CI
   configuration, and what handles payments and secrets. `NEVER_AUTO_MERGE` finds them by their common names for a merge and a revert ("The merge
   decision"); a repository names its own in `protectedPaths`; an agent run that touches one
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
- **What works without an App:** merging, disarming, the watch, the post-merge run (started by
  the merge run) and finding the change to revert. A merge does not start other `on: push` workflows, a
  deployment for example. **What does not:** a revert without a person. `aletha factory workflow`
  renders the App's token with `--app-id-var` and `--app-key-secret`.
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
| `merge`   | merge what may merge          | F-1         | no            |
| `watch`   | switch auto-merge off         | K-4         | no            |
| `revert`  | revert what broke main        | F-2         | no            |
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

`aletha factory check` prints one line per automation, or one line per problem and exit 1. One that is on
and whose rendered workflow is missing gets a second line that names the file.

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
  line and writes with that SHA. GitHub answers 409 when the file moved meanwhile ([contents API](https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents)); then
  it reads again, at most five times, after a random wait that grows. A branch rule can answer 409
  too, so the refusal after the last try holds GitHub's own words. Its third argument decides on the lines just read, so a check
  such as the budget and the write that depends on it cannot be split by another writer.
- **No answer to a write,** or one that breaks off or is not JSON, whatever its status: the write is not
  sent again blindly, the next read decides whether the line is there. Only a complete 4xx or a rate
  limit says that nothing was written. A resend carries the SHA of that read, so the lost write and the new one cannot both land.
- **No record, no action.** An action writes `intended` first and its outcome after it. `recordAudit`
  throws when the line is not in the log; whoever acts calls it first and does not catch. An
  `intended` line without an outcome means that nobody knows how it ended (a rate limit, a killed job).
- **Reading.** `aletha factory log [--since <date>] [--automation <name>] [--format text|csv]` reads local
  git objects, offline, from `origin/aletha/audit`, else a local `aletha/audit`. A missing branch says
  how to fetch it. An invalid line refuses the whole log: a budget must not be computed from a part.

**It is not tamper-proof.** Whoever holds a token that may write contents can append a line, true or
not, and without a ruleset also rewrite the branch. Protect it with a ruleset on `aletha/audit` with
[Block force pushes and Restrict deletions](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets):
history then shows every change. Do not require a pull request or status checks there: the contents
API could no longer write. With an App of its own a team can also restrict updates to that App.

A push to the branch starts no workflow: GitHub uses the workflow files
[of the pushed commit](https://docs.github.com/en/actions/concepts/workflows-and-actions/workflows), and the
branch has none. The commits carry `[skip ci]`
([skipping workflow runs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs))
as a precaution.

## Budgets

The PRD asks for a token budget per automation and per day, with a hard stop.

- `budget.perRunTokens` limits one run, `budget.perDayTokens` all runs of all automations of a UTC day
  together; an automation's own `perDayTokens` limits its part of the day.
- Tokens are input, output, cache read and cache write added up, as in the cost per merged pull request
  ([usage.md](usage.md)).
- `budgetLeft` (`packages/core/src/agent-budget.ts`) computes the day from the log's `agent-run` lines. A run counts on the day it started; `factory admit` therefore reads the month before, too. A run that started and never reported its tokens counts with its
  whole `perRunTokens`, so a crash cannot win budget.
- Before a run starts, the day's rest must hold a whole `perRunTokens`. Otherwise a `refuse` line with the
  numbers is written instead of `intended`.
- While it runs, `meterRun` reads the agent's own session files every few seconds (the readers of
  `aletha usage record`). Over the limit ends the run. No count for more than a minute ends it as
  well, and so does a session file that cannot be read: an unmeasured run has no hard limit, so an agent
  whose sessions Aletha cannot read cannot be used here. Without a count at the end the run is
  `unmeasured` and counts with its whole limit, whatever was read before.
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
  `aletha/audit`. `factory run` refuses to start in a checkout with changed files, and with a credential it can see: in
  the environment a token of GitHub (also of an Enterprise Server), the OIDC and runtime tokens of
  Actions, and every `SLACK_*`, `SENTRY_*` and `LINEAR_*` variable; in the git config
  `http.extraheader`, a URL with a user name or password (`remote.*.url`, `url.*.insteadOf`), and, set
  in the repository, `core.sshCommand` (the SSH key of `actions/checkout`) and `credential.helper`. It
  names where, never what. It cannot see a credential under a name of the team's own choosing.
- **One admission, one run.** `factory run` needs an open `intended` line of this very run, attempt,
  automation, subject and commit, and claims it with the ref `refs/aletha/admissions/<sha256 of the
line>`, which git creates only once per repository. `local` names no run, so a local line is good
  only on its own UTC day. `settle` closes the line only from the same commit. Two jobs with a clone
  each and the same run, attempt and subject are not told apart: a workflow has one `run` job per
  `admit`.
- **The agent** gets the brief on stdin, a fresh git worktree on a new branch
  (`<branchPrefix><N>-<automation>-<run>` for an issue, else `aletha/<automation>-<run>`), the
  environment `aletha verify` gives a skill plus `agent.env`, a process group of its own and
  `timeoutMinutes`. A signal to `factory run` kills the group and removes the worktree.
- **The verdict comes from facts,** never from what the agent printed: the exit code, the budget, the commits on the branch, the changed files against
  `protectedPaths` and `agentPaths`, and the gate over the branch with the default branch's config.
  `AGENT_FAILURES` names each way to fail. Uncommitted files are removed before the gate runs. The agent can write to the repository its
  worktree shares, so the runner's git ignores replace refs, grafts, hooks and diff settings.
- **The log.** `--log` keeps the first 10 MiB of what the agent prints; without it the output is dropped.
  An agent can print its own key: do not upload the file, or redact it first. Actions masks secrets
  in its job log, not in an artifact.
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

## The merge decision

`mergeDecision` (`packages/core/src/merge-decision.ts`) is pure and answers for one pull request at one head.
It merges only with no reason against it, and names every reason. What was not read is a reason.

| Condition                                                                                                               | Code                                                 |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `automations.merge` is on, nothing is paused                                                                            | `automation`                                         |
| `autoMerge.enabled`                                                                                                     | `auto-merge-off`                                     |
| no open issue of the watch                                                                                              | `switched-off`                                       |
| level 3 is in force today, or `autoMerge.override` holds                                                                | `level`                                              |
| the demotion rule does not hold; it beats every override                                                                | `demoted`                                            |
| no `aletha/revert-*` branch: only `factory revert` or a person merges those                                             | `factory-revert`                                     |
| open, no draft, head in this repository, base is the default branch                                                     | `state`, `base`                                      |
| every changed file was listed, also under its earlier name                                                              | `files-unread`                                       |
| all of them inside `agentPaths`; a policy without `agentPaths` allows nothing                                           | `outside-agent-paths`                                |
| none matches `protectedPaths`                                                                                           | `protected-path`                                     |
| none is never automatic                                                                                                 | `never-automatic`                                    |
| the required checks were read from both of GitHub's sources                                                             | `checks-unread`                                      |
| `aletha/guardrails`, `aletha/evidence`, `aletha/feature-map` and each required check are `success` at exactly this head | `check`                                              |
| nobody's last review requests changes, every review thread is resolved, both lists are complete                         | `changes-requested`, `open-thread`, `reviews-unread` |

- **`neutral` and `skipped` are not green.** Several reports of one name have to be green all. A required
  check that names a GitHub App counts only from that App. A ruleset that requires a _workflow_ names it
  by its path, which no check carries: such a repository never merges by itself.
- **Never automatic** is `NEVER_AUTO_MERGE` (`packages/core/src/never-auto-merge.ts`): the words of every file
  and folder name, split at punctuation and in camelCase, plus some globs. Case is ignored, and no policy can
  shorten the list.

  | Kind             | Words and names, among others                                                                                                                                                                                 |
  | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | CI configuration | `.github/`, `.gitlab-ci*`, `.circleci/`, `.buildkite/`, `Jenkinsfile*`, `azure-pipelines*`                                                                                                                    |
  | infrastructure   | docker, terraform, infra, helm, k8s, kubernetes, ansible, nginx; `compose*.yml`, `*.tf`, `Chart.yaml`                                                                                                         |
  | migrations       | migrate, migration, migrations, alembic, flyway, liquibase; `V*__*.sql`, `schema.prisma`, `schema.rb`                                                                                                         |
  | auth             | every word that starts or ends with auth (authenticate, authorize, oauth, `requireAuth`), but not author, authoring or authority; login, session, password, permission, credential, jwt, saml, sso, iam, rbac |
  | deploy           | deploy, deployment; `Procfile*`, `fly*.toml`, `vercel.json`, `wrangler.*`, `app.yaml`                                                                                                                         |
  | payments         | payment, payout, billing                                                                                                                                                                                      |
  | secrets          | secret, crypto, encrypt, decrypt, keystore; `.env*`                                                                                                                                                           |
  | rules            | `.aletha/policy.json`, `.aletha/automations.json`, `.aletha/gate.json`, `CODEOWNERS`                                                                                                                          |

  **Names are a heuristic.** Auth code in `src/keyring/` is not found: add the path to `protectedPaths`.

- **A check is believed by its name and App.** Whoever holds a token that may write checks can report one, as
  everywhere on GitHub; let the ruleset name the App.
- **Who opened it** does not matter: the paths and the checks decide, for a person's pull request too.
- **Switching it on** needs `autoMerge.enabled` and either the confirmed level 3 or an override
  ([init-policy.md](init-policy.md)), and `merge` in the automations file. Both files need a person.

## The merge command

`aletha factory merge [--pr <n>] [--dry-run]` judges the open pull requests one at a time, oldest first, and
prints `merge #<n>` or `wait #<n>: <reasons>`.

- **It merges at the moment it decides and never arms GitHub's auto-merge.** An armed pull request is merged by
  GitHub later, at a head nobody judged, without a line in the log and maybe without a post-merge run.
  `autoMerge.mode: native` is for `ship`; the command says that it does not use it. What a person armed
  it neither disarms nor counts.
- **The rules are the default branch's.** The policy and the automations file have to be regular files
  of the checked-out commit, not links, and that has to be the branch's tip; after a merge of its own the run
  goes on from that merge commit, but only when it landed on the judged tip and is no revert, which can change
  the level. When someone else merged meanwhile, everything waits for the next run. The merge that raced with
  that commit is made: GitHub has no way to ask for a base.
- **The level** is today's (`levelNow` in `packages/cli/src/level/level.ts`), from a `metrics fetch` snapshot
  at most two days old. The numbers are those of the last whole day of the snapshot; reverts, a
  confirmation and the end of an override count today.
- **Merging** is `PUT /pulls/{n}/merge` with the judged head as `sha`, by `autoMerge.method`. GitHub answers 409
  when the head moved and 405 when a rule stands against it
  ([merge a pull request](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)): a `wait`, never
  a second try. A lost answer is looked up. The command never approves; a repository that requires an
  approval waits for one. An objection that arrives in the seconds between the reading and the merge is
  not seen; only a rule of GitHub's (required reviews, resolved conversations) covers those.
- **The log first.** This and the last month are parsed before the `intended` line: over a log nobody can read
  nothing merges.
- **The watch's issue** is read again right before each merge. Merge and watch also share one concurrency
  group.
- **After every merge** it starts the post-merge workflow, when `revert` is on and the file is installed. A
  push does that only sometimes: never with `GITHUB_TOKEN`, nor when the merge's message holds `[skip ci]`,
  which an author can write. With an App the same commit is so measured twice; the two results count together ("The revert decision").
  When GitHub refuses the start, a person is told.
- **One issue** labelled `aletha-factory` collects what only a person can settle; nothing is taken out of it
  before they close it.

## The watch

`aletha factory watch` acts on the same answer as the merge decision (`levelAllowsMerge`): when the demotion rule
holds, or level 3 is not in force while auto-merge is on, it disarms every armed pull request, whoever
armed it, and opens one issue labelled `aletha-demotion` with the trigger, the reverted changes, the flaky
runs and the way back.

- **At once:** no merge depends on the watch having run. The merge decision reads the numbers itself.
- **Back on is a person's.** While the issue is open nothing merges by itself: every run disarms what somebody
  armed since, whatever the level is, also when it could not be judged. When the cause is gone the
  issue says so and gets one comment; closing it is the decision. `.aletha/policy.json` is never written.
- **An outsider's issue** with the same words is ignored: only one written by a bot or a member counts.
- **The checkout** has to be a commit of the default branch, or it refuses. When GitHub does not say so, it
  still switches off and is exit 1.
- **A level that cannot be judged** (no snapshot, or one older than two days) is exit 1. Without an open issue
  nothing is disarmed: the merge run merges nothing then, but what a person armed GitHub still merges. The
  red run says so; run `aletha-metrics` again, or press **Disable auto-merge** on those pull requests.

## The revert decision

`revertDecision` (`packages/core/src/revert-decision.ts`) is pure. A step is red when it failed twice in a row on the
same commit. A change is reverted only by the run of its own commit, and only when it is the one change since the last
green one. A later red commit can have another cause, also when the main line was red before, so it goes to a
person in an entry of its own that names its failing steps; so do two merges between green and red, and a main
line that is still red after a revert.

**The runs of one commit are a set.** Another run can measure it again (a push and a dispatch, a re-run): any
green and any red one together are a flake, which stays one, and a run that measured nothing takes nothing
back and reverts nothing (`combinedVerdict`).

A person decides, and gets every reason, when the change is a revert, was pushed without a pull request, or
touches a protected or never automatic path (a reverted migration can lose data); when a later change
touched the same files; when two reverts were merged in the last 24 hours already, so the third of a day
is not automatic; for a flake, which is recorded as neither green nor red, so that the next red change is not
taken for the only candidate; for a commit that was not measured; and when no green commit is known, so
also for the first merges after switching it on. A path outside `agentPaths` alone is no such reason: the
revert puts back what a person approved before. Nothing is reverted when a later commit is green.

## The revert command

`aletha factory revert --commit <sha> --results <file>`:

1. checks the result file, and refuses one that is invalid, of another commit or of another run, before any
   request; no file means "not measured";
2. records the result as the commit status `aletha/main-line`: what the next run knows of this commit;
3. clones the checkout, fetches the default branch's tip and decides by the policy and automations file there;
4. takes the change up in the audit log, in one step with the check that nobody did in this or the last month;
5. commits the revert with the line `This reverts commit <sha>.`, which [K-2](metrics.md) resolves it by,
   pushes `aletha/revert-<sha7>` and opens the pull request; an existing branch is never pushed over;
6. waits until GitHub calls it ready with at least one required check, all of them `success`, no objection of a
   reviewer and the same head and base; then fetches the default branch once more and takes the whole
   decision again, with the policy and the automations file there: a kill switch, a fix, a revert or a change
   on top that landed meanwhile stops it. Then it merges at that head. When a person merged it first,
   that counts. The audit line holds the minutes since the first red result;
7. comments once on the original pull request, for its author: the failing steps, the log, what to prove
   first, and the ticket. When a run was cut off before that, the next run of the commit does it. No tracker state is changed: the product has no adapter for a remote tracker,
   so the comment names the ticket.

Before the fourth step it compares the change with the merge commit of the pull request its subject names; when
they differ, a person decides.

Everything else ends in exit 1 and one issue labelled `main-red`, which gets an entry per event with the reasons,
the candidates and the open revert. Nobody but a person takes an entry out, by closing the issue. That includes ten minutes that were not enough: nothing is
bypassed, and the revert stays open for a person. With `--workflow-token` that is every revert, at once.

The three gate checks judge a revert like any pull request. Where the evidence check asks every branch for a
proof, a revert is red and goes to a person.

## The post-merge run

`aletha factory smoke --results <file>` measures one commit: each of the gate's checks of the phase `exec`, then
every feature with a recorded pass. Each is a step of its own, and a red one runs once more: red is the same
check twice. It has 240 seconds; a step that was cut off, killed
or could not start (a missing program, exit 126 or 127, a failed doctor, a refusal of `verify drive`) is not
measured, never red: the runner's fault reverts nobody's change. The file is strict JSON without free text (`packages/core/src/smoke-result.ts`), because the
job that wrote it ran merged code.

A main line whose checks take longer than that is never green for the automation, and every merge ends in the
issue: give `phase: "exec"` to the checks that fit, or leave `revert` off.

## The workflows

`aletha factory workflow <merge|watch|revert> --cli "<command>"` renders them
(`packages/core/src/factory-workflow.ts`); the inputs and refusals are those of `gate workflow`.

| File                        | Runs                                                                                | Jobs                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `aletha-factory-merge.yml`  | when the workflow `aletha` ends, hourly, by hand                                    | one, with the write token                                                                                |
| `aletha-factory-watch.yml`  | after `aletha-metrics` and `aletha-factory-revert`, daily, by hand                  | one, with the write token                                                                                |
| `aletha-factory-revert.yml` | on a push to the default branch, by hand; the merge run starts it after every merge | `check` runs the code: 6 minutes, `contents: read`, no secret; `act` reverts and reads only the artifact |

- The job that writes checks out the default branch, never a pull request, and has the token in one step.
- `merge` and `watch` restore the snapshot the daily metrics run saved. Without that workflow
  ([metrics-daily-run.md](metrics-daily-run.md)) the level is unknown and nothing merges.
- With `GITHUB_TOKEN` opening the revert also needs the repository setting "Allow GitHub Actions to create
  and approve pull requests". The commands never approve.
- `merge` and `watch` share the concurrency group `aletha-factory`, so a switch-off waits for a merge run under way
  and the next merge run sees it.
- They and `act` queue with `queue: max`
  ([concurrency](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency)):
  the default would drop a waiting run, and with it a commit's result.
- **The snapshot comes from the Actions cache**, which every run on the default branch can write. `check` runs
  merged code there, so code that already got into the default branch could plant a snapshot that hides a
  demotion. Reverts are counted from git and cannot be hidden; the flake rate and the list of required checks
  can. GitHub's own rules on the default branch do not depend on it.
- The App's step is `packages/core/src/app-token-step.ts`; #1233 uses it for the gate workflow. The variable
  holds the App's client ID.

## When a call fails

A call can break off with GitHub having done it or not. The command then ends in a state named here, and always
with exit 1: a red workflow run, which is all that is left when GitHub takes no issue either. An act whose
outcome is unknown keeps its `intended` line without an outcome. `failures.test.ts` breaks the call of every
row, and fails for a call the commands make that has none. A refusal of the merge itself (403, 405, 409) is an
answer, a `wait`.

| Command  | Call that fails                           | End state                                                                            | Issue             | Exit |
| -------- | ----------------------------------------- | ------------------------------------------------------------------------------------ | ----------------- | ---- |
| `merge`  | list the open pull requests               | nothing is judged                                                                    | –                 | 1    |
| `merge`  | read the watch's issue                    | counts as switched off: nothing merges                                               | –                 | 1    |
| `merge`  | read a pull request                       | not merged; the others are judged                                                    | –                 | 1    |
| `merge`  | read or start the audit log               | nothing merges, also when only the last month's file cannot be read                  | –                 | 1    |
| `merge`  | write the line before a merge             | not merged                                                                           | –                 | 1    |
| `merge`  | merge                                     | looked up; still unknown: the post-merge run starts, nothing more merges in this run | `aletha-factory`  | 1    |
| `merge`  | start the post-merge run                  | merged; a person starts the run                                                      | `aletha-factory`  | 1    |
| `merge`  | write the line after a merge              | merged, the post-merge run started; nothing more merges in this run                  | `aletha-factory`  | 1    |
| `merge`  | read what the merge landed on             | merged; nothing more merges in this run                                              | –                 | 1    |
| `merge`  | write the issue                           | what it was about is in the run's output only                                        | –                 | 1    |
| `merge`  | write the line after the issue            | told                                                                                 | `aletha-factory`  | 1    |
| `watch`  | read the default branch                   | switched off all the same when it has to be; a recovery is not said                  | `aletha-demotion` | 1    |
| `watch`  | list the armed pull requests              | nothing disarmed, the issue says so; `merge` stops for it                            | `aletha-demotion` | 1    |
| `watch`  | disarm                                    | the issue names what may still be armed; the others are disarmed                     | `aletha-demotion` | 1    |
| `watch`  | write a line                              | all disarmed                                                                         | `aletha-demotion` | 1    |
| `watch`  | read or write the issue                   | all disarmed; `merge` reads the same level and merges nothing                        | –                 | 1    |
| `watch`  | say in the issue that the cause is gone   | the issue is as before; the next run says it                                         | –                 | 1    |
| `watch`  | comment that the cause is gone            | the issue says it, nobody gets a notification                                        | –                 | 1    |
| `revert` | read the default branch                   | nothing reverted                                                                     | `main-red`        | 1    |
| `revert` | clone the repository                      | nothing reverted                                                                     | `main-red`        | 1    |
| `revert` | record the result                         | nothing reverted                                                                     | `main-red`        | 1    |
| `revert` | read the recorded results                 | nothing reverted                                                                     | `main-red`        | 1    |
| `revert` | read the change's pull request            | nothing reverted                                                                     | `main-red`        | 1    |
| `revert` | take the change up                        | nothing reverted                                                                     | `main-red`        | 1    |
| `revert` | push the branch                           | nothing opened                                                                       | `main-red`        | 1    |
| `revert` | write the line before opening             | nothing opened; the issue names the pushed branch                                    | `main-red`        | 1    |
| `revert` | open the pull request                     | looked up; still unknown: the issue names the branch                                 | `main-red`        | 1    |
| `revert` | write the line after opening              | reverted, the author was told                                                        | –                 | 1    |
| `revert` | read its checks                           | not merged; the issue names the revert                                               | `main-red`        | 1    |
| `revert` | read the main line again before the merge | not merged; the issue names the revert                                               | `main-red`        | 1    |
| `revert` | merge it                                  | looked up; still unknown: the issue names the revert, the log has no outcome         | `main-red`        | 1    |
| `revert` | write the line after the merge            | reverted, the author was told                                                        | –                 | 1    |
| `revert` | tell the author                           | reverted; the issue asks a person to tell; another run of this commit tells          | `main-red`        | 1    |
| `revert` | read or write the issue                   | as it was, reverted or not; the next run of this commit tells                        | –                 | 1    |
| `revert` | write the line after the issue            | told                                                                                 | `main-red`        | 1    |

The rows of `revert` are those of a red result. For a green one a failing call is exit 1 without an issue: the
commit then counts as not measured, and the next red change goes to a person.

A run that GitHub kills is red as well and leaves its `intended` line. The next run of the same commit opens the
issue for a revert that was taken up and told nobody.

The states of the three commands and the rules between them are `aletha-states` blocks in the feature maps
`factory-merge`, `factory-watch` and `factory-revert`; `state-maps.test.ts` replays every edge against the code.

## What the next tickets build on

- #1233 (manifest, gate workflow, signals, drills): the `automations` object, `AUDIT_ACTIONS`, `appTokenStep`, the
  three jobs above.
- #1238 (agent-driven automations): `admit`, `run`, `settle` and the result file.
