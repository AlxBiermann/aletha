## Summary

#1131 asked for the request format of optional correction screening: per commit or pull request one text-only batch for the `decide` entry, built from the untagged comment projection (#1129) and the review candidates of the screening snapshot (#1130), with a separate local map from each question to what it asks about. The core entry now has `buildScreeningBatches`, which does exactly that and nothing more: no model call, network, threshold, answer reading or CLI wiring. Nothing a user runs changes; #1136 and #1137 will call it.

## Changes

- One batch per commit, then per pull request, in collection order; a commit and a pull request never share one, and a group without an eligible candidate gives no batch.
- Each candidate gets one `noul` named `q1`, `q2`, … in its batch, whose fixed instructions name its `state` item by that id and ask the ticket's question for its kind; no input text reaches a question name or instruction.
- `state` is `JSON.stringify({ items })` with only each comment's text and, for a review start, its own diff hunk; paths, links, SHA, dates, PR numbers, notes, tags, queue and other signals stay off the wire.
- The local map binds a review question to the review start's one deterministic `review comment` entry and an untagged question to its proposed row, never to text or reply position.
- Left out before batching: sources the queue holds under any class (dismissed and pre-`unclassified` classes too), a source repeated with other text (a blank copy too) or in another group (equal copies in one group count once), an untagged comment on a deterministic entry's source, a review start without exactly one `review comment` entry, blank text or hunk.
- A group whose request is larger than `SCREENING_REQUEST_MAX_BYTES` (65,536 UTF-8 bytes) is listed as bypassed whole; other groups and every input row stay as they were.
- The `correct` feature map records the builder; its drive ran again unchanged.

## After merge

none

## Risks and deviations

- The byte limit counts the `{ state, questions }` object the builder hands `decide`, not the model name `decide` adds from the policy.
- A source repeated with different text or in two groups is left out entirely rather than keeping the first copy, so advice cannot attach to the wrong text; collect's deterministic rows for it are unaffected.

## Untested until merge

none
