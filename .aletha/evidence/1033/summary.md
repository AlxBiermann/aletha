## Summary

The ticket asked to remove the five ratchet baseline counts of the ticket body linter, the related
lookup and the tracker's JSON reads without changing what they do. The functions are split into
small helpers and the two catches that treated every failure as bad output now catch only a JSON
`SyntaxError`. For a user of the repo nothing changes: `lint`, `start`, `new` and `ship` print and
refuse exactly as before, and the gate no longer allows these five violations in these files.

## Changes

- `tools/ticket/body.mjs`: `markdownLines` takes its heading and fence decisions from `headingOf`
  and `nextFence`; `lintTicketBody` concatenates one error list per section check in the old order
  (complexity 18 and 12 → at most 10).
- `tools/ticket/github.mjs`: `firstMergedPr` finds the first merged closing PR with an early return
  and `find`, which stops at the same PR as the old `break`; a failed lookup is still reported,
  not refused (max-depth 4 → 3).
- `tools/ticket/github.mjs`: the new shared `parseJsonOrUndefined` returns `undefined` only for a
  `SyntaxError` and rethrows any other error; `checkBuckets` still refuses output that is not JSON,
  not a list, or lists a `null` check, the cases the old `.map` threw on.
- `tools/ticket/tracker/github-project.mjs`: `graphql` parses through the same helper; a failed
  call, non-JSON output or a reply without `data` is still refused with the GraphQL error.
- `node tools/gate/checks/ratchet.mjs update` removed the five entries from `.aletha/baseline.json`
  and `refactoring.md` gains the recipe "Keep a refusal on bad tracker output when narrowing its
  parse".

## After merge

none

## Risks and deviations

- `ratchet update` also added `max-depth` to the baseline's `cleared` list: the `github.mjs` entry
  was the last `max-depth` count in the repo, so the rule now holds every file at zero. No other
  baseline entry changed and Scope needed no change.
- No feature map in `.agents/skills/*/features/` covers these files, so there was no feature to
  drive; the behaviour is proven by the unchanged suites (P1, P2) and the untouched test files (P3).
- No existing test reaches the refusals of `checkBuckets` (not JSON, not a list, a `null` check)
  or of the tracker's `graphql` (no `data`), and the ticket keeps the test files unchanged. A
  one-off comparison of the old and new `checkBuckets` parse over 14 outputs (empty, not JSON,
  `null`, `{}`, a string, a number, `[]`, `[null]`, `[1]`, lists of objects with and without a
  `null`) gave the same buckets or refusal for each; it is not part of the evidence.

## Untested until merge

none
