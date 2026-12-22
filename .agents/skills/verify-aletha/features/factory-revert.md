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
- It reverts exactly one change, in the run of that change's own commit: the one change since the last green one, when the same check failed twice. Before the merge it fetches the default branch and takes the whole decision again. The revert is a pull request from `aletha/revert-<sha7>`; it is merged at its head once its required checks are green, within 10 minutes of the first red result.
- The runs of one commit count together: a green and a red one are a flake for a person, and a run that measured nothing takes nothing back. A later red commit goes to a person with its failing steps.
- The revert's commit holds `This reverts commit <sha>.`, so the revert rate counts it. The audit log holds the minutes.
- The original pull request gets one comment for its author: the failing steps, the log, the revert, what to prove first, and its ticket.
- A person decides, in one issue labelled `main-red`, and the exit is 1: a flake; a commit that was not measured; several candidates; a change that is a revert, was pushed directly, or touches a protected or never automatic path; a later change of the same files; the third revert within 24 hours; a conflict; a red or late check of the revert; a main line still red after the revert; a subject that names another pull request; a kill switch pulled while it waited; anything GitHub refuses or does not answer. A flake counts as neither green nor red for the next change. A revert that a person merged first is a success.
- A result file that is invalid, of another commit or another run is refused before any request. A missing one is "not measured".
- The same commit is not taken up twice: the audit log of this and the last month decides. A second run makes sure the issue names the revert's branch, and tells the author when the run before was cut off after the merge. The issue gets one entry per event and keeps them all until it is closed. The policy and the automations file are those of the default branch's tip.
- `--workflow-token`: the pull request was opened with `GITHUB_TOKEN`, whose checks GitHub holds back, so it goes to a person at once.

One red change between the runs that measure the main line. `red` is a run of its own commit; `-and-refused`: GitHub refuses the merge; `-and-cut-off`: the merge call and the issue fail; `-and-mute`: it merges, comments and the issue fail. `later-red` is a run of a later commit, `doubt` one of its own that is a flake with the others. `untold`: reverted, and nobody was told; `cut-off`: taken up, and nobody was told. `packages/cli/src/factory/state-maps.test.ts` replays every edge against the code:

```aletha-states
{
  "schema": 1,
  "states": ["idle", "reverted", "untold", "person-told", "cut-off"],
  "initial": "idle",
  "events": ["red", "red-and-refused", "red-and-cut-off", "red-and-mute", "later-red", "doubt"],
  "transitions": [
    { "from": "idle", "event": "red", "to": "reverted", "outcome": "revert" },
    { "from": "idle", "event": "red-and-refused", "to": "person-told", "outcome": "ask" },
    { "from": "idle", "event": "red-and-cut-off", "to": "cut-off", "outcome": "red-run" },
    { "from": "idle", "event": "red-and-mute", "to": "untold", "outcome": "revert-and-red-run" },
    { "from": "idle", "event": "later-red", "to": "person-told", "outcome": "ask" },
    { "from": "idle", "event": "doubt", "to": "person-told", "outcome": "ask" },
    { "from": "reverted", "event": "red", "to": "reverted", "outcome": "nothing" },
    { "from": "reverted", "event": "red-and-refused", "to": "reverted", "outcome": "nothing" },
    { "from": "reverted", "event": "red-and-cut-off", "to": "reverted", "outcome": "nothing" },
    { "from": "reverted", "event": "red-and-mute", "to": "reverted", "outcome": "red-run" },
    { "from": "reverted", "event": "later-red", "to": "reverted", "outcome": "ask" },
    { "from": "reverted", "event": "doubt", "to": "reverted", "outcome": "ask" },
    { "from": "untold", "event": "red", "to": "reverted", "outcome": "tell-author" },
    { "from": "untold", "event": "red-and-refused", "to": "reverted", "outcome": "tell-author" },
    { "from": "untold", "event": "red-and-cut-off", "to": "reverted", "outcome": "tell-author" },
    { "from": "untold", "event": "red-and-mute", "to": "untold", "outcome": "red-run" },
    { "from": "untold", "event": "later-red", "to": "untold", "outcome": "ask" },
    { "from": "untold", "event": "doubt", "to": "untold", "outcome": "ask" },
    { "from": "person-told", "event": "red", "to": "person-told", "outcome": "red-run" },
    { "from": "person-told", "event": "red-and-refused", "to": "person-told", "outcome": "red-run" },
    { "from": "person-told", "event": "red-and-cut-off", "to": "person-told", "outcome": "red-run" },
    { "from": "person-told", "event": "red-and-mute", "to": "person-told", "outcome": "red-run" },
    { "from": "person-told", "event": "later-red", "to": "person-told", "outcome": "ask" },
    { "from": "person-told", "event": "doubt", "to": "person-told", "outcome": "ask" },
    { "from": "cut-off", "event": "red", "to": "person-told", "outcome": "ask" },
    { "from": "cut-off", "event": "red-and-refused", "to": "person-told", "outcome": "ask" },
    { "from": "cut-off", "event": "red-and-cut-off", "to": "cut-off", "outcome": "red-run" },
    { "from": "cut-off", "event": "red-and-mute", "to": "cut-off", "outcome": "red-run" },
    { "from": "cut-off", "event": "later-red", "to": "person-told", "outcome": "ask" },
    { "from": "cut-off", "event": "doubt", "to": "person-told", "outcome": "ask" }
  ],
  "rules": [
    { "name": "no-revert-for-a-flake", "event": "doubt", "outcome": "revert", "from": [] },
    { "name": "no-revert-for-a-later-red-commit", "event": "later-red", "outcome": "revert", "from": [] },
    { "name": "nothing-is-reverted-twice", "event": "red", "outcome": "revert", "from": ["idle"] },
    { "name": "a-red-run-always-ends-somewhere", "event": "red", "outcome": "nothing", "from": ["reverted"] }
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
