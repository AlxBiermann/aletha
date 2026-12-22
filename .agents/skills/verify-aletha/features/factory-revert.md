---
covers:
  - "packages/core/src/revert-decision*"
  - "packages/core/src/revert-notice.ts"
  - "packages/cli/src/factory/revert*"
  - "packages/cli/src/factory/issue.ts"
  - "packages/cli/src/factory/remote.ts"
  - "packages/cli/src/factory/act.ts"
  - "fixtures/factory/github-stub.ts"
  - "fixtures/factory/repo.ts"
  - "fixtures/factory/server.ts"
last_verified: 2026-12-22
status: verified
---

# factory revert

## Sub-features

- `aletha factory revert --commit <sha> --results <file> [--dry-run]` reads what `factory smoke` measured on a commit of the main line, records it as the commit status `aletha/main-line`, and reverts the change that broke it.
- It reverts exactly one change: the first red one after the last green one, when it failed twice and everything in between was measured. The revert is a pull request from `aletha/revert-<sha7>`; it is merged at its head once its required checks are green, within 10 minutes of the first red result.
- The revert's commit holds `This reverts commit <sha>.`, so the revert rate counts it. The audit log holds the minutes.
- The original pull request gets one comment for its author: the failing steps, the log, the revert, what to prove first, and its ticket.
- A person decides, in one issue labelled `main-red`, and the exit is 1: a flake; a commit that was not measured; several candidates; a change that is a revert, was pushed directly, or touches a protected or never automatic path; a later change of the same files; the third revert within 24 hours; a conflict; a red or late check of the revert; a main line still red after the revert; anything GitHub refuses or does not answer.
- A result file that is invalid, of another commit or another run is refused before any request. A missing one is "not measured".
- The same commit is never taken up twice: the audit log decides. A second call makes sure an issue is open. The policy and the automations file are those of the default branch's tip.
- `--workflow-token`: the pull request was opened with `GITHUB_TOKEN`, whose checks GitHub holds back, so it goes to a person at once.

## How to get to it (user POV)

Switch the automation `revert` on and install the workflow of `aletha factory workflow revert`. A revert without a person needs the team's own GitHub App. During development the command is `node packages/cli/src/bin.ts factory revert`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-revert`. On a scratch repository with a bare remote, against a stub of GitHub on `127.0.0.1` that squashes for real: a green commit; a red one, which is reverted (branch, pull request, merge, comment, the four audit lines); `metrics changes`, which resolves the revert; a second call; a migration, which goes to an issue; a result of another commit; no result file.

## Gotchas

- It works in a clone of its own at the remote's fresh tip; the checkout is only read.
- The wait for checks, the red revert, the refusals and the merge commit's first parent are in `packages/cli/src/factory/revert.test.ts`.
- The token travels to git in the environment, only to the GitHub server over https.
- The stub's merge is a local squash. No run here has reverted anything on GitHub.
