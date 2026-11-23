## Summary

With the label tracker, a status change adds the new label and then removes the old one, so for a moment an issue carries two `status:` labels. When several tickets ran at once, `start` sometimes saw that moment and refused with `#N: 2 status labels`, although nothing was wrong (#176 and #166 had to be started again). Now the tracker reads again, up to three more times and three seconds apart, when the only problems it sees are such pairs, and refuses as before when a pair is still there after the last read. Every other broken label refuses at once, as today.

## Changes

- `next`, `start` (and its count of tickets in progress), `new` and the related-ticket lines no longer refuse because another ticket's label change is half done: the tracker reads the issue list (or the one issue) again and uses the first read that shows no pair.
- A pair that stays, as a crash between adding and removing a label leaves it, still refuses with the same text, issue, both labels and the `gh issue edit … --remove-label` command, plus `seen on 4 reads over 9 s`; the wait adds at most 9 seconds.
- Three labels in one dimension, a label name outside the model, or a pair next to any other problem refuse at the first read, without waiting.
- The ticket tools share one blocking `sleep` helper (`tools/lib/sh.mjs`); `tools/ticket.mjs` uses it instead of its own copy.
- `docs/architecture.md` ("One label per dimension") describes the re-reads and the message.

## After merge

none

## Risks and deviations

- Tightened before `start`: added `tools/lib/sh.mjs` and `tools/ticket.mjs` to the Scope, so the adapter's default pause is the same `sleep` function `tools/ticket.mjs` used, moved to `tools/lib/sh.mjs` instead of copied.
- The tests replace the pause by setting the adapter's `sleep` property; `trackerFor` is unchanged.

## Untested until merge

The race on GitHub itself: it was reproduced only with the stub `gh`, whose world switch removes the old label after a given number of reads, as the other process's `DELETE` did when `start` refused on 2026-11-22 and 23.
