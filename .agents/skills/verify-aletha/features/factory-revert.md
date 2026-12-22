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
- A person decides, in one issue labelled `main-red`, and the exit is 1: a flake; a commit that was not measured; several candidates; a change that is a revert, was pushed directly, or touches a protected or never automatic path; a later change of the same files; the third revert within 24 hours; a conflict; a red or late check of the revert; a main line still red after the revert; a subject that names another pull request; a kill switch pulled while it waited; anything GitHub refuses or does not answer. A flake counts as neither green nor red for the next change. A revert that `factory merge` or a person merged first is a success.
- A result file that is invalid, of another commit or another run is refused before any request. A missing one is "not measured".
- The same commit is never taken up twice: the audit log decides. A second call makes sure the issue names it. The issue gets one entry per event and keeps them all until it is closed. The policy and the automations file are those of the default branch's tip.
- `--workflow-token`: the pull request was opened with `GITHUB_TOKEN`, whose checks GitHub holds back, so it goes to a person at once.

One change of the main line, where `doubt` is a flake or an unmeasured commit; `works` and `fails` are the next call; `packages/cli/src/factory/state-maps.test.ts` replays a failure in every state before the end, a doubt and repeated calls against the code:

```aletha-states
{
  "schema": 1,
  "states": ["idle", "claimed", "pushed", "open", "merged", "telling", "reverted-and-told", "person-told", "red-run"],
  "initial": "idle",
  "events": ["red", "doubt", "works", "fails"],
  "transitions": [
    { "from": "idle", "event": "red", "to": "claimed", "outcome": "claim" },
    { "from": "idle", "event": "doubt", "to": "telling", "outcome": "ask" },
    { "from": "idle", "event": "works", "to": "idle", "outcome": "nothing" },
    { "from": "idle", "event": "fails", "to": "idle", "outcome": "nothing" },
    { "from": "claimed", "event": "red", "to": "claimed", "outcome": "queue" },
    { "from": "claimed", "event": "doubt", "to": "claimed", "outcome": "queue" },
    { "from": "claimed", "event": "works", "to": "pushed", "outcome": "push" },
    { "from": "claimed", "event": "fails", "to": "telling", "outcome": "ask" },
    { "from": "pushed", "event": "red", "to": "pushed", "outcome": "queue" },
    { "from": "pushed", "event": "doubt", "to": "pushed", "outcome": "queue" },
    { "from": "pushed", "event": "works", "to": "open", "outcome": "open" },
    { "from": "pushed", "event": "fails", "to": "telling", "outcome": "ask" },
    { "from": "open", "event": "red", "to": "open", "outcome": "queue" },
    { "from": "open", "event": "doubt", "to": "open", "outcome": "queue" },
    { "from": "open", "event": "works", "to": "merged", "outcome": "merge" },
    { "from": "open", "event": "fails", "to": "telling", "outcome": "ask" },
    { "from": "merged", "event": "red", "to": "merged", "outcome": "queue" },
    { "from": "merged", "event": "doubt", "to": "merged", "outcome": "queue" },
    { "from": "merged", "event": "works", "to": "reverted-and-told", "outcome": "tell-author" },
    { "from": "merged", "event": "fails", "to": "telling", "outcome": "ask" },
    { "from": "telling", "event": "red", "to": "telling", "outcome": "queue" },
    { "from": "telling", "event": "doubt", "to": "telling", "outcome": "queue" },
    { "from": "telling", "event": "works", "to": "person-told", "outcome": "tell-person" },
    { "from": "telling", "event": "fails", "to": "red-run", "outcome": "red-run" },
    { "from": "reverted-and-told", "event": "red", "to": "telling", "outcome": "ask" },
    { "from": "reverted-and-told", "event": "doubt", "to": "telling", "outcome": "ask" },
    { "from": "reverted-and-told", "event": "works", "to": "reverted-and-told", "outcome": "nothing" },
    { "from": "reverted-and-told", "event": "fails", "to": "reverted-and-told", "outcome": "nothing" },
    { "from": "person-told", "event": "red", "to": "person-told", "outcome": "nothing" },
    { "from": "person-told", "event": "doubt", "to": "telling", "outcome": "ask" },
    { "from": "person-told", "event": "works", "to": "person-told", "outcome": "nothing" },
    { "from": "person-told", "event": "fails", "to": "person-told", "outcome": "nothing" },
    { "from": "red-run", "event": "red", "to": "telling", "outcome": "ask" },
    { "from": "red-run", "event": "doubt", "to": "telling", "outcome": "ask" },
    { "from": "red-run", "event": "works", "to": "red-run", "outcome": "nothing" },
    { "from": "red-run", "event": "fails", "to": "red-run", "outcome": "nothing" }
  ],
  "rules": [
    { "name": "no-revert-for-a-flake-or-an-unmeasured-commit", "event": "doubt", "outcome": "claim", "from": [] },
    { "name": "nothing-is-reverted-twice", "event": "red", "outcome": "claim", "from": ["idle"] },
    { "name": "only-an-open-revert-is-merged", "event": "works", "outcome": "merge", "from": ["open"] },
    { "name": "a-failure-after-the-claim-is-never-silent", "event": "fails", "outcome": "nothing", "from": ["idle", "reverted-and-told", "person-told", "red-run"] },
    { "name": "only-an-issue-nobody-takes-is-a-red-run-alone", "event": "fails", "outcome": "red-run", "from": ["telling"] }
  ]
}
```

## How to get to it (user POV)

Switch the automation `revert` on and install the workflow of `aletha factory workflow revert`. A revert without a person needs the team's own GitHub App. During development the command is `node packages/cli/src/bin.ts factory revert`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-revert`. On a scratch repository with a bare remote, against a stub of GitHub on `127.0.0.1` that squashes for real: a green commit; a red one, which is reverted (branch, pull request, merge, comment, the four audit lines); `metrics changes`, which resolves the revert; a second call; a migration, which goes to an issue; a result of another commit; no result file.

## Gotchas

- It works in a clone of its own at the remote's fresh tip; the checkout is only read.
- The wait for checks, the red revert, the refusals and the merge commit's first parent are in `packages/cli/src/factory/revert.test.ts`.
- The token travels to git in the environment, only to the GitHub server over https.
- The stub's merge is a local squash. No run here has reverted anything on GitHub.
