## Summary

The `correct` skill now describes the correction loop with the commands that exist today instead of a hand-written `jq` grouping. Once a week you file a triage ticket; the agent runs `trellis correct collect`, gives the oldest 25 `unclassified` queue lines a class or `dismissed`, commits the queue (that PR merges by itself), and for every class `trellis correct report` lists it writes a proposal, proves it with `trellis correct propose` and files a `correction` ticket that you merge. To test the text, I ran one real triage of this repository on a temporary clone by following it literally; its 25 decisions and three proposals are kept as fixtures. This repository's own queue is unchanged.

## Changes

- `SKILL.md`: new section "Collect and triage, weekly" (the `collect` line, 25 lines per run, the next triage ticket when more wait, who merges); "Enforce" runs `correct report` and `correct propose`, drops the reconstructed `--expect-exit 1` state, and says how a class that only skill text can hold leaves `report`; "Record, every time" and "When it ships" are unchanged.
- `references/triage.md`: a "Weekly run" section (why `--since` is the oldest queue date, the first run on an empty queue, the local `main`, GitHub snapshots you fetch with a token, the 25-line stop and the triage ticket's body) and how to open each kind of source, including a review finding by `git show`.
- `references/proposals.md`: leaves the occurrence and ancestry rules to `propose`, and adds what only judgment catches: a review finding fixed before merge never reached `main` and cannot be cited; `propose` sees only the exit code, so a check that fails because its file did not exist yet, or that greps for the fix's own text, is accepted yet proves nothing; the correction ticket is blocked by the triage ticket and commits the proposal and its check files.
- `fixtures/corrections/walkthrough/`: the 25 triaged lines and the three proposals of the walk-through.

## After merge

- Once a week, file the triage ticket: copy the ticket body under "Weekly run" in `.agents/skills/correct/references/triage.md` into a file, put today's date into its title (an open ticket with the same title would be reused) and the number of waiting lines into its Goal (`node packages/cli/src/bin.ts correct report` prints it on its last line), then run `node tools/ticket.mjs new <file> --status Ready --label loop`. About 107 lines wait for the first run.
- Optional, for GitHub signals (closed agent PRs, change requests, review comments): run `node packages/cli/src/bin.ts correct fetch --since <date> --out <path outside the repo>` with `GITHUB_TOKEN` set, and name that path in the triage ticket's Goal.

## Risks and deviations

- Tightened the ticket before start: Scope gained `references/triage.md`, `references/proposals.md` and the fixture folder, and the proofs gained one accepting and one refusing run of every documented command plus the walk-through (P3 to P13).
- The walk-through (P8, P10 to P12) on a clone at `7db02c9`: `collect` queued 107 review findings; the first 25 went into 19 classes (11 new, 8 existing), none dismissed; `report` then listed `decision-from-pr-side-input`, `detector-misses-equivalent-form` and `test-inherits-ambient-env`. `test-inherits-ambient-env` is proven: its check fails at the parent of #149's fix on #147's form, and on the working tree it also guards #49's form (tests with another branch prefix). `decision-from-pr-side-input` is accepted by `propose`, but the review showed that its check only greps for names the fix of #42 added, so it proves nothing; the reference now names that pitfall and keeps the file as the example. `detector-misses-equivalent-form` is refused: all its occurrences were review findings fixed before their PR merged, so no commit of `main` holds the mistake.
- Three steps could not be followed correctly with the first text: citing a commit for a class made only of findings fixed before merge, telling a real proof from one that fails for another reason, and a `setup` that installs offline on CI. All three are now in `references/proposals.md`; the first is follow-up #338.
- The first CI run failed P11: the documented offline `pnpm install` for a check's `setup` passed on my machine but failed on CI's `gate-exec`, because pnpm 11's supply-chain check needs registry metadata the runner lacks. Adding `--trust-lockfile` (it skips that check; the lockfile comes from a commit on `main`) fixed it. `docs/architecture.md` and the `correct-propose` feature map still name the old command: follow-up #349.
- The class names and levels are my judgment from the walk-through, not decisions for the real queue: the first real triage may decide differently.
- Volume: this repository produced 107 blocker and major review findings in six days, so 25 lines per weekly run fall behind; the skill files the next triage ticket each time. Raise the number in `SKILL.md` if you prefer fewer, longer runs.
- P3 and P8 clone this repository into a temporary folder, as #293's proof did, because the `with-copy` helper copies files without their history.

## Untested until merge

none
