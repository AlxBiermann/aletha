# Principles as architecture

1. **Deterministic CLI, judgment in skills.** Aletha has no model of its own. Everything checkable
   (schema, lint, drift, ratchet, gate, metrics) is CLI code. Everything that needs judgment (repo
   interview, forming correction classes, slicing tickets) is a skill that the user's harness runs;
   the CLI validates its result. One optional exception: a decision model (`decisionModel` in
   `.aletha/policy.json`) answers typed yes/no, choice and score questions about text with
   probabilities, never generated text. It may sort, suggest or flag. It is advisory: it never
   changes a gate verdict, a merge, a level or what counts as a protected path. Gates stay offline
   and deterministic. Without configuration or caller access, every command works as before. If
   advice is unavailable or uncertain, the harness skill or a human decides as before.
2. **Repo files are the contracts.** `.aletha/policy.json`, `.aletha/corrections.jsonl`,
   `.aletha/evidence/<issue>/evidence.json`, `.aletha/baseline.json`, the feature map under
   `.agents/skills/verify-<app>/features/`, and the rule table in `AGENTS.md`.
3. **The gate bootstraps like a compiler.** Stage 0 is dependency-free Node scripts under `tools/`
   (protected): standalone checks and helpers, no runner of its own since #404. Stage 1 is the
   product CLI bundled into one file, `tools/vendor/aletha.mjs`, and the ESLint plugin bundled into
   `tools/vendor/eslint-plugin.mjs`, updated only by a human-merged promote PR. The gate never runs
   from the working-tree code it checks.
4. **One command everywhere.** `pnpm gate` runs every row of `.aletha/gate.json` through the
   product runner (the launcher `tools/gate/launch.mjs`) in pre-push and locally; the stop hooks
   run the same rows. CI runs them split by phase, so the required job `gate` executes no PR code
   beyond protected config; `gate-exec`, also required, runs the PR's tests and proofs without a
   token (see [One command and the CI jobs](one-command.md)).
5. **Three packages in the MVP**, more only with a second consumer: `@aletha/core` (pure, depends
   only on `zod`), `@aletha/cli` (IO and commands, one folder `src/<module>/` per module),
   `@aletha/eslint-plugin` (presets). After the MVP, one package per framework verifier,
   `@aletha/verify-<stack>` (#273). All are `private: true`; `core` and the verifier packages
   reach users inlined in the `aletha` bundle. Development runs directly from the
   `.ts` sources through Node type stripping (`erasableSyntaxOnly`, `.ts` import paths); there is no
   build step.
6. **Separate agent identity.** Agents act as the GitHub App `trellis-ai-workflow-agent[bot]`
   (`identity.agent: "app"`, #130): the App authors the commits, pushes, opens the PRs and arms
   auto-merge; it has no Administration permission and is never a bypass actor. The owner
   approves code-owned PRs as code owner and merges them, or merges his own protected PRs through
   the pull-request-only admin bypass ([Code-owner enforcement](code-owner-enforcement.md)). The `main` ruleset
   enforces it: one approval and the code owner's review (#129), so a protected PR cannot merge
   on the App's word. The CI job `protected-paths` (runs on `pull_request_target` with
   base-branch code) turns red and labels such a PR, approves as `github-actions[bot]` only PRs
   that need no human, and withdraws that approval otherwise; `tools/ticket.mjs ship` never
   enables auto-merge for such a PR; harness hooks forbid `gh pr merge` (advisory). What this does
   not cover yet is under [Still exposed](base-judges-pr.md) and [Rollback](agent-identity.md).
7. **Auto-merge from day 1** for PRs without protected paths. This is an owner decision that departs
   from PRD principle 3 and is recorded as an override in `.aletha/policy.json`. Safeguards: the
   required checks `gate`, `gate-exec` (CI re-runs every evidence command) and `workflow-lint`
   with "branch up to date", the expected ruleset that `ship` checks before arming (see
   [Ruleset drift](ruleset.md)), a WIP limit of 5 tickets in progress (`wip.maxInProgress`; what
   it does not cover is under [Worktrees](worktrees.md), [Parallel work](parallel-work.md)), unresolved review threads block the
   merge, and a red main line opens a `main-red` issue that is worked before anything else.
