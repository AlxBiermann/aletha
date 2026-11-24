## Summary

`docs/architecture.md` (2,595 lines) was the file almost every ticket edited, so parallel PRs kept colliding in it. It is now split into 39 files under `docs/architecture/`, one per area, and `docs/architecture.md` stays at its path as a 59-line index that links every file and names the topics it holds. A ticket now names the section file it changes in its `## Scope`; 35 open tickets were moved over. One protected test read text from the old file and now reads `docs/architecture/metrics.md`, so this PR needs you.

## Changes

- The 39 section files were written by a throwaway cut script kept outside the repository: it assigns every heading and every "Gate architecture" bullet to a file, shifts headings one level up, removes the indentation of sub-bullets that became files, and runs prettier. It ran first on `087e5e8` and again on `main`'s file at `a9814f5` in the merge commit, with the same table, after which the hand edits were applied again. Completeness against `a9814f5` is proven by P4, P5 and P12, not by reading: of 2,585 old text lines, 55 are not found verbatim and 56 new lines appear, each one on an explicit allow-list in the P12 command (2 intro lines now in the index, 51 hand-edited lines, 2 table rows, and their replacements), and nothing is doubled.
- Hand edits in a separate commit: references to text in another file ("Ruleset drift" below) became relative links; the contracts table is sorted by file path and its "Rule table in `AGENTS.md`" row is now "`AGENTS.md` (rule table)" with no schema, since `core/src/agents-md.ts` never existed (`core/src/review.ts` does, since #293); the `.trellis/gate.json` row says the stop hooks read it (#246); "until the CLI is promoted" now says the CLI is promoted (#92) and what #25 still has to do.
- The index tells a branch opened before the split what to do: take `main`'s index and move its paragraph to the section file the index names.
- `tools/ci/metrics-workflow.test.mjs` reads the two K-2 CSV contract lines from `docs/architecture/metrics.md` (path only; the orchestrator's decision, which makes this an owner merge).
- The `## Scope` line for `docs/architecture.md` of 35 open Backlog and Ready issues now names the section file(s), listed under "Risks and deviations" with old and new line; 24 edited Ready issues pass `node tools/ticket.mjs lint`.

## After merge

none

## Risks and deviations

- Beyond the ticket's default cut, areas that tickets edit on their own got their own files: `correction-loop.md` and `correction-github.md`, `gate-runner.md`, `self-hosting.md` (`.trellis/gate.json`, the stop hook), `security-checks.md`, `ratchet.md`, `eslint-plugin.md`, `one-command.md`, `gate-exec-time.md`, `code-owner-enforcement.md`, `merge-queue.md` (Catch-up, Keep-current), `owner-summary.md`, `agent-sessions.md`, `parallel-work.md`, six `metrics-*.md` files and `actions-out-of-minutes.md`. `reference-fixtures.md` keeps its CI jobs `fixtures` and `audit`, and `metrics.md` keeps "Daily summary" with both CSV contracts.
- Links that replaced a quoted name make some lines longer than 100 characters; they were not rewrapped, so the diff stays line for line.
- The frozen P6 command quotes "`gate-exec` time" in double quotes, where bash would run backticks; the captured proof escapes them, as the criterion means. P11 is captured last, after the review, as `pnpm gate --phase static`.
- `main` moved while this ran: #357 (PR #365), #344 (PR #366), #264 (PR #376) and #378 (PR #405) merged, each editing `docs/architecture.md`. Their text is in the section files: the CI jobs per event, the root `audit` in `audit.yml` and its required-check reasoning in `security-checks.md`; the `gate-exec` events and the red main line in `one-command.md`; the bypass run in `evidence.md`, `this-repo.md` and `actions-out-of-minutes.md`; the daily fixture audits in `reference-fixtures.md` (its CI job `audit` bullet still describes only the fixtures' jobs in `fixtures.yml`); the flake-rate note in `metrics-flake-rate.md`; the reviewer's checklist in `protected-paths.md`, `review.md` and `this-repo.md`; the cancel line in `code-owner-enforcement.md`; the stop hook's rounds in `self-hosting.md`; the `test/` fixtures in `eslint-plugin.md`. Two new cross-references from `main` became links and the index names the new bullets.
- Not edited: tickets In progress or In review at the time, #241, #281 and the four merged since (#264, #344, #357, #378); Scope lines without a section note (#59, #61, #70, #77, #150, #238, #332, #349); #367 (its index line is right); Ready #395 ("Gate architecture", "Independent review": `review.md` is clear, but which gate file its rows change is not) and Ready #398 (bare "Gate architecture"), so both still name the index in their Scope. Backlog #349's P1 and #362's P3 grep `docs/architecture.md` for text that is now in a section file.
- Edited issues (old line → new line):

| Issue | Status | Old Scope line | New Scope line(s) |
| --- | --- | --- | --- |
| #95 | backlog | `tools/ticket/criteria.mjs`), `tools/ticket.test.mjs`, `docs/architecture.md` ("Frozen proof | `tools/ticket/criteria.mjs`), `tools/ticket.test.mjs`, `docs/architecture/evidence.md` ("Frozen proof |
| #96 | backlog | `.github/workflows/gate.yml` (job `main-red`), `docs/architecture.md` ("Red main line") | `.github/workflows/gate.yml` (job `main-red`), `docs/architecture/one-command.md` ("Red main line") |
| #114 | ready | `docs/architecture.md` shared: "Gate architecture" and the Guardrails row | `docs/architecture/gate.md` shared: Stage 0 (the `CHECKS` list); `docs/architecture/module-map.md` shared: the Guardrails row |
| #116 | ready | `docs/architecture.md` shared: "Gate architecture" section, ratchet paragraph | `docs/architecture/ratchet.md` shared: the ratchet paragraph |
| #141 | backlog | `docs/architecture.md` ("Code-owner enforcement"). | `docs/architecture/code-owner-enforcement.md` ("Code-owner enforcement"). |
| #177 | backlog | `.dependency-cruiser.cjs`, a test or fixture for the rule, `docs/architecture.md` ("Ticket tracker"). `.dependency-cruiser.cjs` is protected, so ship ends with `awaiting human merge`. | `.dependency-cruiser.cjs`, a test or fixture for the rule, `docs/architecture/ticket-tracker.md` ("Ticket tracker"). `.dependency-cruiser.cjs` is protected, so ship ends with `awaiting human merge`. |
| #196 | backlog | `docs/architecture.md` "Ticket tracker", the Scope bullet | `docs/architecture/ticket-tracker.md` the Scope bullet |
| #209 | backlog | `docs/architecture.md` shared: "Worktrees", "Parallel work" | `docs/architecture/worktrees.md` shared: Worktrees; `docs/architecture/parallel-work.md` shared: Parallel work |
| #265 | ready | `docs/architecture.md` shared: "Gate architecture", the sentence on `edited` | `docs/architecture/one-command.md` shared: the `gate` job's sentence on `edited` |
| #269 | backlog | `docs/architecture.md` shared: the paragraph on when a proof is current | `docs/architecture/evidence.md` shared: the paragraph on when a proof is current |
| #288 | backlog | `docs/architecture.md` shared: "GitHub snapshot" and "Daily metrics run" | `docs/architecture/metrics-github-snapshot.md` shared: GitHub snapshot; `docs/architecture/metrics-daily-run.md` shared: Daily metrics run |
| #338 | ready | `docs/architecture.md` shared: "Correction loop", the `failsAt` rules | `docs/architecture/correction-loop.md` shared: the `failsAt` rules |
| #354 | backlog | `docs/architecture.md` shared: "Tier isolated", the network bullet | `docs/architecture/agent-sessions.md` shared: Tier isolated, the network bullet |
| #362 | backlog | `docs/architecture.md` shared: "This repo vs. the product" ("Actions out of minutes") and the gate section's "Required checks" | `docs/architecture/actions-out-of-minutes.md` shared: Actions out of minutes; `docs/architecture/security-checks.md` shared: Required checks |
| #363 | backlog | `docs/architecture.md` shared: "This repo vs. the product" ("Actions out of minutes") names the tool instead of the script | `docs/architecture/actions-out-of-minutes.md` shared: names the tool instead of the script |
| #379 | ready | `docs/architecture.md` shared: "Gate architecture", the `.trellis/gate.json` paragraph | `docs/architecture/self-hosting.md` shared: the `.trellis/gate.json` paragraph |
| #380 | ready | `docs/architecture.md` shared: "Gate architecture", the ratchet and plugin bundle paragraphs | `docs/architecture/ratchet.md` shared: the ratchet paragraph; `docs/architecture/eslint-plugin.md` shared: the plugin bundle paragraph |
| #381 | ready | `docs/architecture.md` shared: "Gate architecture" (self-hosting steps) | `docs/architecture/self-hosting.md` shared: the self-hosting steps |
| #382 | ready | `docs/architecture.md` shared: "Gate architecture" (the product runner's flags) | `docs/architecture/gate-runner.md` shared: the product runner's flags |
| #383 | ready | `docs/architecture.md` shared: "Gate architecture" (the product runner's flags) | `docs/architecture/gate-runner.md` shared: the product runner's flags |
| #385 | ready | `docs/architecture.md` shared: "Gate architecture" ("One command", "Self-hosting (#25)") | `docs/architecture/one-command.md` shared: One command; `docs/architecture/self-hosting.md` shared: Self-hosting (#25) |
| #386 | ready | `docs/architecture.md` shared: "Gate architecture" ("`gate-exec` time") | `docs/architecture/gate-exec-time.md` shared: `gate-exec` time |
| #387 | ready | `docs/architecture.md` shared: "Gate architecture" ("One command", the `gate` job, "Base judges PR") | `docs/architecture/one-command.md` shared: One command, the `gate` job; `docs/architecture/base-judges-pr.md` shared: Base judges PR |
| #388 | ready | `docs/architecture.md` shared: "Repo contracts" (the corrections row) | `docs/architecture/repo-contracts.md` shared: the corrections row |
| #389 | ready | `docs/architecture.md` shared: "Module map" (Verify) | `docs/architecture/module-map.md` shared: the Verify row |
| #390 | ready | `docs/architecture.md` shared: "Gate architecture" (the built-ins) | `docs/architecture/gate-runner.md` shared: the built-ins |
| #392 | ready | `docs/architecture.md` shared: "Gate architecture" (Stage 1), "Repo contracts" | `docs/architecture/promote.md` shared: Stage 1; `docs/architecture/repo-contracts.md` shared: the feature-map row |
| #393 | ready | `docs/architecture.md` shared: "Gate architecture" ("Explicit config paths") | `docs/architecture/gate.md` shared: Explicit config paths |
| #394 | ready | `docs/architecture.md` shared: "Gate architecture" ("Security checks") | `docs/architecture/security-checks.md` shared: Security checks |
| #396 | ready | `docs/architecture.md` shared: "Repo contracts" (the CODEOWNERS row) | `docs/architecture/repo-contracts.md` shared: the CODEOWNERS row |
| #397 | ready | `docs/architecture.md` shared: "Repo contracts", "Merging the correction queue" | `docs/architecture/repo-contracts.md` shared: Merging the correction queue |
| #400 | ready | `docs/architecture.md` shared: "Gate architecture" (the built-ins), "Repo contracts" (the evidence row) | `docs/architecture/gate-runner.md` shared: the built-ins; `docs/architecture/repo-contracts.md` shared: the evidence row |
| #402 | ready | `docs/architecture.md` shared: "Gate architecture" (evidence), "Repo contracts" (the evidence row) | `docs/architecture/evidence.md` shared: the evidence bullets; `docs/architecture/repo-contracts.md` shared: the evidence row |
| #403 | ready | `docs/architecture.md` shared: "Gate architecture" (evidence), "Repo contracts" | `docs/architecture/evidence.md` shared: the evidence bullets; `docs/architecture/repo-contracts.md` shared: Repo contracts |
| #404 | ready | `docs/architecture.md` shared: "Principles as architecture", "Gate architecture", "This repo vs. the product" | `docs/architecture/principles.md` shared: principles 3 and 4; `docs/architecture/gate.md` shared: the Stage 0 bullet; `docs/architecture/this-repo.md` shared: This repo vs. the product |

## Untested until merge

- Links render as links on GitHub; locally only their targets were checked (P3).
