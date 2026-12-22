---
covers:
  - "packages/core/src/merge-decision*"
  - "packages/core/src/never-auto-merge*"
  - "packages/core/src/pull-state*"
  - "packages/cli/src/factory/merge*"
  - "packages/cli/src/factory/judged-level.ts"
  - "packages/cli/src/factory/remote.ts"
  - "packages/cli/src/factory/act.ts"
  - "fixtures/factory/github-stub.ts"
  - "fixtures/factory/repo.ts"
  - "fixtures/factory/server.ts"
last_verified: 2026-12-22
status: verified
---

# factory merge

## Sub-features

- `aletha factory merge [--pr <n>] [--dry-run] [--github <snapshot>]` judges the open pull requests of the repository one at a time and prints one line each: `merge #<n>` or `wait #<n>: <every reason>`. Exit 0 also when nothing merges.
- It merges only with the automation `merge` on and not paused, `autoMerge.enabled`, level 3 in force today (or `autoMerge.override`), no demotion and no open `aletha-demotion` issue; on the default branch, no draft, no fork; every changed file, also under its earlier name, inside `agentPaths` and neither protected nor never automatic; the three gate checks and every required check `success` at exactly the head; no request for changes and no open review thread. What was not read counts against it.
- Never automatic on any level, whatever the policy says: CI configuration, infrastructure, migrations, auth, deploy, and Aletha's own rules (`NEVER_AUTO_MERGE`).
- `autoMerge.mode` `poll` merges what is ready. `native` also arms GitHub's auto-merge for that head while a rule still waits (an approval, a branch that is behind), but only where the default branch requires the three gate checks.
- A pull request it armed and that no longer qualifies is disarmed before anything else, also when the level is unknown or everything is paused. One that a person armed is left alone.
- Each merge and arming has an `intended` line in the audit log before it and its outcome after it. An `intended` line that cannot be written stops the merge. After a merge onto another commit than the judged one, or of a revert, the rest waits for the next run.
- One pull request that cannot be read is a `wait` and exit 1; the others are judged. The watch's issue is read again before each merge.
- What only a person can settle (it may still be armed, it may have been merged, the post-merge run did not start, the log lacks an act) goes into one issue labelled `aletha-factory`, and the exit is 1. Every failing call and its end state: `docs/architecture/factory.md`, "When a call fails".
- GitHub's no (403, 405, 409) is a `wait` and is not tried again. It never approves and never uses a bypass.
- `--workflow-token` says that the token is a workflow's `GITHUB_TOKEN`: after a merge it starts `aletha-factory-revert.yml`, when that is installed and on, because the merge starts nothing; for the same reason it then arms nothing.

## How to get to it (user POV)

Install the workflow of `aletha factory workflow merge`. By hand: in an up to date checkout of the default branch with its whole history, `aletha metrics fetch --since <60 days ago>`, then `GITHUB_TOKEN=… aletha factory merge --dry-run`. During development the command is `node packages/cli/src/bin.ts factory merge`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-merge`. In a scratch repository with 25 merged changes and a snapshot, against a stub of GitHub on `127.0.0.1`, it runs the real command: a dry run with one pull request that qualifies, one with two reasons against it and one that waits for a rule; the real run, comparing what changed on GitHub and the audit log; a run from a checkout that is behind; `native` mode arming one; a snapshot of three days ago, which disarms it; an unreadable automations file.

## Gotchas

- The checkout must be the default branch's tip, or a merge of this very run: otherwise the rules may have changed and everything waits for the next run.
- Names are a heuristic: a repository with auth code in `src/sessions/` adds that path to `protectedPaths`.
- A comparison of 300 files or more waits for a person: GitHub lists no more.
- A push by someone with write access keeps an auto-merge armed. The workflow starts a run as soon as the gate starts on the new head, and disarms it until the gate is green; the few seconds in between are GitHub's (`docs/architecture/factory.md`, "The merge command").
- The stub answers as GitHub's documentation and schema say. No run here has merged on GitHub.
