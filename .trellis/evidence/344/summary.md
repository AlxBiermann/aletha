## Summary

The reviewer's checklist (`.agents/skills/review-pr/references/checklist.md`) was an agent path, so an agent PR could delete a checklist item, skip review (Markdown only) and merge by itself, and every later review would run without the item. Now `.agents/skills/review-pr/references/**` is a protected path: a PR that changes the checklist waits for you as code owner, like one that changes `eslint.config.js`. Every other skill's `references/**` and all feature maps stay agent paths. This PR itself changes the checklist's protection, not the checklist: it was reviewed with the checklist as it is on `main`.

## Changes

- `.trellis/policy.json`: `protectedPaths` gains `.agents/skills/review-pr/references/**`, right after `.agents/skills/*/SKILL.md`; the protected entry wins over the agent path `.agents/skills/*/references/**` for `review-pr` only.
- `.github/CODEOWNERS`: regenerated with `node tools/gate/checks/codeowners.mjs --write`; the owned line `/.agents/skills/review-pr/references/** @AlxBiermann` (line 41) comes after the unowned `/.agents/skills/*/references/**` (line 9), so GitHub's last-match rule owns the checklist too.
- `fixtures/protected-paths/agent-paths-policy.json` mirrors the new list; `agent-paths.json` gets three cases that both implementations (Stage 0 and `@trellis/core`) run: the checklist needs the new pattern, its case variant `.agents/skills/Review-pr/references/checklist.md` needs it too, `correct`'s `references/triage.md` needs nothing.
- `tools/gate/checks/protected-paths.test.mjs`: the real-policy test names the checklist among the protected files; the test that keeps `work-ticket`'s references unprotected is unchanged and still passes.
- `AGENTS.md` ("Protected paths"), `review-pr/SKILL.md` (one sentence under "What the reviewer gets": a branch that changes the checklist waits for the owner and is reviewed with `origin/main`'s checklist) and `docs/architecture.md` ("This repo's lists", "Independent review", "Protected instruction surface") say what changed.

## After merge

- Decide on #70 (older backlog ticket, same aim, would protect every skill's `references/**`; this PR protects only the checklist on purpose). My recommendation is to close it as superseded: `gh issue close 70 -R AlxBiermann/trellis --reason "not planned" --comment "Superseded by #344: only the review checklist judges; other skills' references stay agent paths."`

## Risks and deviations

- Tightened before `start`: P4 now also proves the order of the two CODEOWNERS lines, P5 is new (the `codeowners` check refuses a hand-edited file without the owned line), the fixture gets a third case (the case variant), and the precautionary Scope line `fixtures/codeowners/**` was dropped (that fixture holds its own lists, not this repo's).
- Case variants: `.agents/skills/Review-pr/references/checklist.md` needs a human under the policy (protected patterns ignore case) but is unowned in CODEOWNERS (GitHub matches case-sensitively). That is the open class of #141; there only the `protected-paths` job's refusal to approve holds such a PR. The real checklist path is owned.
- The `review-pr/SKILL.md` sentence asks a reviewer to use `origin/main`'s checklist when a branch changes it; nothing checks that, but such a branch now needs your merge, which is the enforcer.

## Untested until merge

- The proofs ran on macOS only (Actions starts no jobs until 2026-12-01): P1 and P2 read the list from a pipe through `/dev/stdin`, and P5 runs in a temp copy; on the Linux runner they are expected to behave the same.
- That GitHub requests your review on a later PR that changes `checklist.md` (GitHub reads CODEOWNERS from `main`, so only a PR after this merge shows it).
