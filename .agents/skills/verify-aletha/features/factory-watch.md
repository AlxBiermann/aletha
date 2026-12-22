---
covers:
  - "packages/core/src/demotion-notice*"
  - "packages/core/src/factory-issue.ts"
  - "packages/cli/src/factory/watch*"
  - "packages/cli/src/factory/issue.ts"
  - "packages/cli/src/factory/judged-level.ts"
  - "fixtures/factory/github-stub.ts"
  - "fixtures/factory/repo.ts"
  - "fixtures/factory/server.ts"
last_verified: 2026-12-22
status: verified
---

# factory watch

## Sub-features

- `aletha factory watch [--dry-run] [--github <snapshot>]` judges today's level as `factory merge` does. When the demotion rule holds, or level 3 is not in force while auto-merge is on, it disarms every armed pull request, whoever armed it, then opens one issue labelled `aletha-demotion`.
- The issue names the trigger with value and threshold, the reverted changes, the runs that were green only on a second try, and the way back. An open one is updated, never doubled; a run that finds the same changes nothing.
- While the issue is open `factory merge` merges nothing. When the numbers are good again the issue gets one comment with the proposal; a person switches auto-merge on again by closing it. The policy is never written.
- Each disarming and the issue have their line in the audit log after them. The issue names what GitHub did not disarm, and is opened also when the log cannot be written.
- While the issue is open every run disarms what somebody armed since, also with good numbers and without a snapshot.
- It refuses a checkout that is not on the default branch. When GitHub does not say so, it still switches off and is exit 1.
- Exit 1 when the level could not be judged (no snapshot, one older than two days, another repository's), a pull request stayed armed or a line is missing. A demotion by itself is exit 0.

The watch between its runs, with one pull request a person armed before each; `packages/cli/src/factory/state-maps.test.ts` replays every edge against the code:

```aletha-states
{
  "schema": 1,
  "states": ["quiet", "off", "recovered"],
  "initial": "quiet",
  "events": ["demoted", "good", "unjudged", "person-closes"],
  "transitions": [
    { "from": "quiet", "event": "demoted", "to": "off", "outcome": "disarm-and-tell" },
    { "from": "quiet", "event": "good", "to": "quiet", "outcome": "nothing" },
    { "from": "quiet", "event": "unjudged", "to": "quiet", "outcome": "red-run" },
    { "from": "quiet", "event": "person-closes", "to": "quiet", "outcome": "nothing" },
    { "from": "off", "event": "demoted", "to": "off", "outcome": "disarm" },
    { "from": "off", "event": "good", "to": "recovered", "outcome": "disarm-and-say-it-is-gone" },
    { "from": "off", "event": "unjudged", "to": "off", "outcome": "disarm-and-red-run" },
    { "from": "off", "event": "person-closes", "to": "quiet", "outcome": "merges-again" },
    { "from": "recovered", "event": "demoted", "to": "off", "outcome": "disarm-and-tell" },
    { "from": "recovered", "event": "good", "to": "recovered", "outcome": "disarm" },
    { "from": "recovered", "event": "unjudged", "to": "recovered", "outcome": "disarm-and-red-run" },
    { "from": "recovered", "event": "person-closes", "to": "quiet", "outcome": "merges-again" }
  ],
  "rules": [
    { "name": "an-open-issue-leaves-nothing-armed", "event": "good", "outcome": "nothing", "from": ["quiet"] },
    { "name": "nor-when-the-level-is-not-judged", "event": "unjudged", "outcome": "red-run", "from": ["quiet"] },
    { "name": "a-recovery-is-said-once", "event": "good", "outcome": "disarm-and-say-it-is-gone", "from": ["off"] },
    { "name": "only-a-person-lets-it-merge-again", "event": "good", "outcome": "merges-again", "from": [] }
  ]
}
```

## How to get to it (user POV)

Switch the automation `watch` on and install the workflow of `aletha factory workflow watch`. By hand: `GITHUB_TOKEN=… aletha factory watch --dry-run` in an up to date checkout with a snapshot of `aletha metrics fetch`. During development the command is `node packages/cli/src/bin.ts factory watch`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-watch`. In a scratch repository where 2 of 25 changes were reverted, against a stub of GitHub on `127.0.0.1`: a dry run; the real run, which disarms the two armed pull requests and opens the issue (its text is printed); a second run that changes nothing; `factory merge`, which refuses for the same reason; a snapshot that is too old, exit 1. After each step it compares what changed on GitHub and the audit log.

## Gotchas

- Reverts count from the moment they are merged; the flake rate up to the last whole day of the snapshot.
- Below the minimum sample no rate demotes. A confirmed level 3 then is not in force either, so the watch switches off for that reason unless an override holds.
- It also cancels an auto-merge a person switched on. That person can still merge by hand.
- The recovery and the flaky runs are in `packages/cli/src/factory/watch.test.ts`.
