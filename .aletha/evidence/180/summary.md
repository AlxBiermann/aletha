## Summary

The `review-pr` skill and its checklist get four corrections that reviews of the last weeks asked for. The checklist now has a question for a changed driver file and no longer lets a reviewer run `drive.mjs doctor` in the working tree on a branch that changes a driver. The skill names its four inputs, says a finding's `file` is always a path, and says where an out-of-Scope finding goes when it gets no ticket: under "Risks and deviations" in `summary.md`, as your rule of 2026-11-25 says. The check `node tools/review.mjs check` stays as it is; two new tests pin what it accepts and refuses.

## Changes

- Checklist item 10 (new): for a changed or new driver, every case its feature map names is driven and asserted, every claim of the map has a case, no assertion holds already before its action, and the driver keeps the runner's contract (`DriveFailure`, temp dirs through the helpers, no own `ok` line or exit code). Items 10 to 16 became 11 to 17.
- Checklist preamble: `drive.mjs doctor` runs every driver's top-level code, so on a branch that changes a driver the reviewer runs it only through `with-copy.mjs`.
- Skill: a fresh session gets "the four inputs below" (was "three").
- Skill: `file` is always a path, never `null`: the file the finding is about, `.aletha/evidence/<N>/summary.md` for the summary, the file where the fix belongs for a finding about the whole diff. This matches what the check already demands; none of the 1603 findings on `main` has a `null` file.
- Skill: `ticket:#<n>` names an existing ticket, or a new one only for a reproduced defect or work an MVP requirement needs; every other out-of-Scope finding is written under "Risks and deviations" in `summary.md` and answered `wontfix: <reason>` saying so.
- `tools/review.test.mjs`: a test accepts the shapes the skill prescribes, a second one refuses a `file` that is `null`, empty or a number.

## After merge

none

## Risks and deviations

- Two findings that recurred in reviews this week got no checklist line because no item of the ticket covers them: a test whose result depends on machine speed, and proofs captured before the last fix.
- No new resolution marker for "recorded in the summary": `wontfix: <reason>` carries it, as about 40 records on `main` already do. A marker of its own would have to reach `packages/core/src/review.ts`, `correct collect` and the PR's review summary, all outside this ticket. The check verifies only that a `wontfix` has a reason, not what the reason says.
- `.agents/skills/work-ticket/SKILL.md` step 10 still says "Follow-up work: `node tools/ticket.mjs new <file.md>`" without the limit `review-pr` now states (a new ticket only for a reproduced defect or for work an MVP requirement needs). That file is protected and outside this ticket's Scope, so the two skills disagree on follow-up work outside a review until it changes.

## Untested until merge

none
