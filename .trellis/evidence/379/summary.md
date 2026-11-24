## Summary

Since the promote of #378, the stop hook of an agent session on a red ticket branch blocks three times and then lets the session go; the third block told the agent to hand over "as your workflow says", without naming a command. This PR sets this repo's hand-over line in `.trellis/gate.json` (`stop.handoff`), so the third block now ends with the exact command, `node tools/ticket.mjs block <N> "<what each round tried; what is still red; what you need decided>"`, with the issue number filled in: every hand-over ends in a decision you can answer. You asked to check the wording: the real third block is quoted under Changes. Nothing else about the stop hook changes.

## Changes

- `.trellis/gate.json` gains `stop.handoff`: ``Round {rounds} and the gate is still red: stop fixing and run `node tools/ticket.mjs block {issue} "<what each round tried; what is still red; what you need decided>"`.`` It asks for the decision the agent needs, because `ticket.mjs block` posts the text under "Blocked: needs a human decision … Answer here". This is the ticket's text plus `; what you need decided`, as the orchestrator asked after the first review. It uses only the two placeholders the product accepts (`{issue}`, `{rounds}`; P1 shows the vendored bundle accepts the file, P4 that it refuses an unknown `{round}`). `stop.rounds` stays unset, so the product's default of 3 rounds applies (PRD H-1); `stop.next` is unchanged.
- The third block, as an agent sees it, driven through the real launcher `tools/hooks/stop.mjs` in a scratch copy on the ticket branch `agent/999-probe` whose gate has one red row `probe`. Claude Code (hook command from `.claude/settings.json`) and omp (`--harness omp`) print the same reason:

  ```
  ✖ probe

  ✖ probe
  probe is red

  gate: RED (probe)

  Round 3 and the gate is still red: stop fixing and run `node tools/ticket.mjs block 999 "<what each round tried; what is still red; what you need decided>"`.
  ```

- Full sequence, both harnesses, with the same red report on every stop and with a report that changes each time: stops 1 and 2 block with `stop.next` (`Fix the cause, then finish with node tools/ticket.mjs ship. …`), stop 3 blocks with the hand-over line above, stop 4 goes through (Claude Code: no output; omp: `{"block":false}`). Unchanged cases, both harnesses, all let the stop go: a red gate off a ticket branch, a red gate with the marker `.trellis/.cache/blocked-999`, and a green gate on the ticket branch. P2 and P3 capture the four-stop sequence.
- `tools/gate/gate-json.test.mjs` pins `stop` as exactly `{ next, handoff }`, in that order, with both texts; a missing or changed hand-over, another key order, an extra key, or a `stop.rounds` of its own is red (17 tests pass, P5; without the hand-over the test fails, P6).
- `AGENTS.md`: the stop-gate rule now says a session on a ticket branch cannot end on a red gate until the stop hook's third red round tells it to hand over with `ticket.mjs block` (P7). "Ask only for the irreversible", which listed the only reasons to run `ticket.mjs block`, adds the hand-over round, so the two no longer contradict each other (a reviewer finding).
- `docs/architecture/self-hosting.md`: the `.trellis/gate.json` paragraph names `stop.handoff`, the 3 rounds and the test's pin; the stop-hook step no longer says the hand-over line is the product default.

## After merge

none

## Risks and deviations

- At round 3 the line tells the agent to run `node tools/ticket.mjs block <N> …`, which comments on the issue, labels it `needs-human`, sets it back to Backlog and writes the marker that lets the session stop. A session run by an orchestrator whose own instructions say "report to the orchestrator" at the hand-over round now gets a repo instruction that also moves the ticket to Backlog; the two do not conflict, but the board changes.
- The hand-over text deviates from the ticket's Goal item 1, which gave it "exactly" without `; what you need decided`. The proof criteria still hold unchanged: P1 and P4 do not quote the text, and P2 and P3 anchor on `block 999`.
- The quoted report shows `✖ probe` twice (the gate's one-line verdict, then the check's output under its heading); that is the product's report format, not part of this change.
- The ticket's Goal named `docs/architecture.md`, "Gate architecture"; since #291 that paragraph lives in `docs/architecture/self-hosting.md`, which the Scope already named. I corrected the Goal line before `start`.
- The drive used a gate config reduced to one red row (with this repo's `stop` key) instead of the full gate, which takes about 90 s per stop; the rounds count the same whatever the rows are.

## Untested until merge

- P2 to P4 and P6 run in scratch copies and use `jq` and `sh`; on the Ubuntu runner they run only when `gate-exec` re-runs the proofs, and GitHub Actions starts no jobs for this repository until 2026-12-01.
- A live Claude Code or omp session ending on a red gate: no harness runs in CI. Both entries were driven as the harnesses call them (hook JSON on stdin into `tools/hooks/stop.mjs`).
