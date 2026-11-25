## Summary

The correction loop can now check a class proposal before anyone writes a correction ticket. A proposal is a small JSON file that names a class of repeated mistakes, the queue entries it rests on, the earlier commit where the mistake happened, and the check that should catch it. `trellis correct propose` refuses it unless the entries really are two separate incidents of that class and the commit is part of this repository's history before `HEAD`. It never runs the check yet; the next ticket (#301) does that. `trellis correct report` now counts separate incidents instead of queue lines, the same way `propose` does, so two comments on one pull request count once.

## Changes

- New command `trellis correct propose`, given a proposal file such as `.trellis/proposals/test-timeout-under-load.json` (and optionally `--file` with another queue): validates the file (schema 1) and prints the counted incidents and the failing commit, or every problem with the key it belongs to. It writes nothing and never runs the check command.
- A proposal must cite queue entries of its class from at least two separate incidents: an issue, a pull request (with all its comments and reviews), a review record's ticket, or a commit counts once, whatever the dates.
- A proposal is refused when its class is already enforced by another rule, when its failing commit is unknown, not before `HEAD` or `HEAD` itself, or when a file the check needs is absolute, outside the repository, or not a regular file.
- Proposals have no `doc` level: a check must be able to fail at a commit, and prose cannot.
- `trellis correct report` lists a class only when it has two separate incidents and no rule; on this repository's queue it still prints nothing.
- The worked example from this repository, `test-timeout-under-load` (#167 and #200, failing at the merge of PR #202 before the fix in PR #212), validates; the same class with #167 alone is refused with `1 occurrence`.

## After merge

none

## Risks and deviations

- The incident key is read from the source text only. A pull request and the issue it fixes, or a pull request and its merge commit, still count as two incidents; a review record written without a GitHub remote (`#173`) and one with it (`AlxBiermann/trellis#173`) also count as two.
- `propose` reads the queue and the git helpers on its own instead of sharing them with `correct.ts`, because #293 is changing `correct.ts` at the same time; a later ticket can merge the two readers.
- Proposal files go under `.trellis/proposals/`, which is outside the agent paths, so the first real proposal will wait for your merge. This ticket adds none there; the cases live under `fixtures/corrections/proposals/`.

## Untested until merge

none
