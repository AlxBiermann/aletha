## Summary

This lays the ground the factory's automations will stand on: one file that switches them on, one log of everything they do, a token budget with a hard stop, and one runner that starts the team's own agent without a token. No automation is built and nothing switches itself on: without `.aletha/automations.json` every automation is off. GitHub's documentation settled the open question about its built-in token: a pull request opened with `GITHUB_TOKEN` gets its checks only after a person approves them, so unattended reverts and map care will need the team's own App.

## Changes

- #1213: `docs/architecture/factory.md` records the decisions, what `GITHUB_TOKEN` does not start (with links), the trust boundary and what stays open.
- #1214: `aletha factory check` prints which automations are on, or each mistake in `.aletha/automations.json` at its key. New repositories protect that file.
- #1215: every action is one line on the branch `aletha/audit`. Two writers never lose a line, and an agent run that is not recorded does not start; one record starts one run.
- #1215: `aletha factory log` prints the log offline, as text or CSV.
- #1223: `aletha factory budget` prints per automation what a day used and what is left. A run that never reported its tokens counts with its whole limit.
- #1224: `aletha factory run` starts the agent in a fresh worktree with the brief on stdin and no token, ends it over its time or token limit, and judges the branch by git and the gate, not by what the agent says.
- #1224: `aletha factory admit` (before) and `aletha factory settle` (after) hold the token and write the log, so the job with the agent never needs one.

## After merge

none

## Risks and deviations

- `admit` and `settle` are two commands the member issues do not name. The runner's job may hold no token, yet its start and its tokens must be in the log, so the steps before and after it need a command.
- The common day budget is one limit for all automations together; an automation's own limit only lowers its part. The issue's text allows a reading per automation too; this is the stricter one.
- The first commit of `aletha/audit` holds a README instead of an empty tree: GitHub documents creating a tree only from entries.
- The log is not tamper-proof: whoever holds a token that may write contents can add a line. The section names the ruleset that protects its history.
- The agent runs as the same user as the runner and can reach that user's home folder. The section says to use a machine that is thrown away.
- `factory run` refuses to start with a GitHub, Actions, Slack, Sentry or Linear credential it can see. A secret under a name of the team's own choosing it cannot recognise.
- Behind a proxy whose URL holds a user name or password the agent gets no proxy, and `factory run` does not say so yet; `aletha verify` does.
- `aletha metrics fetch` takes its wait before a retry from a shared file now; its behaviour is the same.
- The ticket was started next to #1197 and #1226 although their files overlap, with the owner's reason for parallel batches; expect small merges in shared files.

## Untested until merge

- Nothing was sent to GitHub: the log is proven against a stub that behaves as GitHub's documentation describes.
- No real agent ran. The runner is proven with a script that commits and writes a session file; Claude Code and omp under it are untried.
