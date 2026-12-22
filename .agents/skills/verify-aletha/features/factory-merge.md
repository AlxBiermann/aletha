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
- Never automatic on any level, whatever the policy says: CI configuration, infrastructure, migrations, auth, deploy, payments, secrets and Aletha's own rules (`NEVER_AUTO_MERGE`), found by the words of file and folder names: `src/requireAuth.ts` is one, `src/author.ts` is not.
- It merges at the moment it decides and never arms GitHub's auto-merge: `autoMerge.mode: native` is for `ship`, and the command says that it does not use it. What a person armed it leaves alone.
- Each merge has an `intended` line in the audit log before it and its outcome after it. An `intended` line that cannot be written, and a log of this or the last month that cannot be read, stop the merge. After a merge onto another commit than the judged one, or of a revert, the rest waits for the next run.
- One pull request that cannot be read is a `wait` and exit 1; the others are judged. The watch's issue is read again before each merge.
- What only a person can settle (it may have been merged, the post-merge run did not start, the log lacks an act) goes into one issue labelled `aletha-factory`, which keeps every entry until it is closed, and the exit is 1. Every failing call and its end state: `docs/architecture/factory.md`, "When a call fails".
- GitHub's no (403, 405, 409) is a `wait` and is not tried again. It never approves and never uses a bypass.
- After every merge it starts `aletha-factory-revert.yml`, when that is installed and `revert` is on.

What switches the merging off, for one qualifying `pull`; `packages/cli/src/factory/state-maps.test.ts` replays a `pull` in every state against the code:

```aletha-states
{
  "schema": 1,
  "states": ["on", "paused", "demoted", "paused-and-demoted", "log-broken", "paused-and-log-broken", "demoted-and-log-broken", "paused-and-demoted-and-log-broken"],
  "initial": "on",
  "events": ["pull", "pause", "resume", "demotion", "person-closes", "log-breaks", "log-heals"],
  "transitions": [
    { "from": "on", "event": "pull", "to": "on", "outcome": "merge" },
    { "from": "on", "event": "pause", "to": "paused", "outcome": "switch" },
    { "from": "on", "event": "resume", "to": "on", "outcome": "switch" },
    { "from": "on", "event": "demotion", "to": "demoted", "outcome": "switch" },
    { "from": "on", "event": "person-closes", "to": "on", "outcome": "switch" },
    { "from": "on", "event": "log-breaks", "to": "log-broken", "outcome": "switch" },
    { "from": "on", "event": "log-heals", "to": "on", "outcome": "switch" },
    { "from": "paused", "event": "pull", "to": "paused", "outcome": "wait" },
    { "from": "paused", "event": "pause", "to": "paused", "outcome": "switch" },
    { "from": "paused", "event": "resume", "to": "on", "outcome": "switch" },
    { "from": "paused", "event": "demotion", "to": "paused-and-demoted", "outcome": "switch" },
    { "from": "paused", "event": "person-closes", "to": "paused", "outcome": "switch" },
    { "from": "paused", "event": "log-breaks", "to": "paused-and-log-broken", "outcome": "switch" },
    { "from": "paused", "event": "log-heals", "to": "paused", "outcome": "switch" },
    { "from": "demoted", "event": "pull", "to": "demoted", "outcome": "wait" },
    { "from": "demoted", "event": "pause", "to": "paused-and-demoted", "outcome": "switch" },
    { "from": "demoted", "event": "resume", "to": "demoted", "outcome": "switch" },
    { "from": "demoted", "event": "demotion", "to": "demoted", "outcome": "switch" },
    { "from": "demoted", "event": "person-closes", "to": "on", "outcome": "switch" },
    { "from": "demoted", "event": "log-breaks", "to": "demoted-and-log-broken", "outcome": "switch" },
    { "from": "demoted", "event": "log-heals", "to": "demoted", "outcome": "switch" },
    { "from": "paused-and-demoted", "event": "pull", "to": "paused-and-demoted", "outcome": "wait" },
    { "from": "paused-and-demoted", "event": "pause", "to": "paused-and-demoted", "outcome": "switch" },
    { "from": "paused-and-demoted", "event": "resume", "to": "demoted", "outcome": "switch" },
    { "from": "paused-and-demoted", "event": "demotion", "to": "paused-and-demoted", "outcome": "switch" },
    { "from": "paused-and-demoted", "event": "person-closes", "to": "paused", "outcome": "switch" },
    { "from": "paused-and-demoted", "event": "log-breaks", "to": "paused-and-demoted-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-demoted", "event": "log-heals", "to": "paused-and-demoted", "outcome": "switch" },
    { "from": "log-broken", "event": "pull", "to": "log-broken", "outcome": "wait" },
    { "from": "log-broken", "event": "pause", "to": "paused-and-log-broken", "outcome": "switch" },
    { "from": "log-broken", "event": "resume", "to": "log-broken", "outcome": "switch" },
    { "from": "log-broken", "event": "demotion", "to": "demoted-and-log-broken", "outcome": "switch" },
    { "from": "log-broken", "event": "person-closes", "to": "log-broken", "outcome": "switch" },
    { "from": "log-broken", "event": "log-breaks", "to": "log-broken", "outcome": "switch" },
    { "from": "log-broken", "event": "log-heals", "to": "on", "outcome": "switch" },
    { "from": "paused-and-log-broken", "event": "pull", "to": "paused-and-log-broken", "outcome": "wait" },
    { "from": "paused-and-log-broken", "event": "pause", "to": "paused-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-log-broken", "event": "resume", "to": "log-broken", "outcome": "switch" },
    { "from": "paused-and-log-broken", "event": "demotion", "to": "paused-and-demoted-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-log-broken", "event": "person-closes", "to": "paused-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-log-broken", "event": "log-breaks", "to": "paused-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-log-broken", "event": "log-heals", "to": "paused", "outcome": "switch" },
    { "from": "demoted-and-log-broken", "event": "pull", "to": "demoted-and-log-broken", "outcome": "wait" },
    { "from": "demoted-and-log-broken", "event": "pause", "to": "paused-and-demoted-and-log-broken", "outcome": "switch" },
    { "from": "demoted-and-log-broken", "event": "resume", "to": "demoted-and-log-broken", "outcome": "switch" },
    { "from": "demoted-and-log-broken", "event": "demotion", "to": "demoted-and-log-broken", "outcome": "switch" },
    { "from": "demoted-and-log-broken", "event": "person-closes", "to": "log-broken", "outcome": "switch" },
    { "from": "demoted-and-log-broken", "event": "log-breaks", "to": "demoted-and-log-broken", "outcome": "switch" },
    { "from": "demoted-and-log-broken", "event": "log-heals", "to": "demoted", "outcome": "switch" },
    { "from": "paused-and-demoted-and-log-broken", "event": "pull", "to": "paused-and-demoted-and-log-broken", "outcome": "wait" },
    { "from": "paused-and-demoted-and-log-broken", "event": "pause", "to": "paused-and-demoted-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-demoted-and-log-broken", "event": "resume", "to": "demoted-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-demoted-and-log-broken", "event": "demotion", "to": "paused-and-demoted-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-demoted-and-log-broken", "event": "person-closes", "to": "paused-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-demoted-and-log-broken", "event": "log-breaks", "to": "paused-and-demoted-and-log-broken", "outcome": "switch" },
    { "from": "paused-and-demoted-and-log-broken", "event": "log-heals", "to": "paused-and-demoted", "outcome": "switch" }
  ],
  "rules": [
    { "name": "merges-only-when-nothing-switched-it-off", "event": "pull", "outcome": "merge", "from": ["on"] }
  ]
}
```

## How to get to it (user POV)

Install the workflow of `aletha factory workflow merge`. By hand: in an up to date checkout of the default branch with its whole history, `aletha metrics fetch --since <60 days ago>`, then `GITHUB_TOKEN=… aletha factory merge --dry-run`. During development the command is `node packages/cli/src/bin.ts factory merge`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs factory-merge`. In a scratch repository with 25 merged changes and a snapshot, against a stub of GitHub on `127.0.0.1`, it runs the real command: a dry run with one pull request that qualifies, one with two reasons against it and one that waits for a rule; the real run, comparing what changed on GitHub and the audit log; a run from a checkout that is behind; `native` mode, which arms nothing; a snapshot of three days ago; rules nobody merged and an unreadable automations file.

## Gotchas

- The checkout must be the default branch's tip, or a merge of this very run: otherwise the rules may have changed and everything waits for the next run.
- Names are a heuristic: a repository with auth code in `src/keyring/` adds that path to `protectedPaths`.
- A comparison of 300 files or more waits for a person: GitHub lists no more.
- The stub answers as GitHub's documentation and schema say. No run here has merged on GitHub.
