## Summary

`ticket.mjs lint`, `start` and `new --status Ready` now refuse a `## Scope` bullet whose note names
a second repo path: the error quotes the line and says `names a second path in its note. Fix: one
path per bullet`. Before, such a path sat in the note unseen: `ship` reported it as outside Scope
(#868) and the overlap check never saw it. Notes with rule ids, package names, flags or paths
relative to something else stay valid.

## Changes

- A note's code span counts as a second path when it is a glob with a `/` whose first segment is a
  name at the root of `HEAD`'s tree (`git ls-tree`, so `node_modules` and untracked folders never
  count), and no glob of the same Scope overlaps it (`tools/ticket/scope.mjs`). Overlap, not
  containment: a feature map's `covers` glob in a note next to a bullet for a file it matches
  stays valid.
- The error quotes the offending span after `names a second path`.
- `aletha/no-swallowed-catch`, `@aletha/core`, `--schema 3`, `references/x.md` and bare
  `package.json` in a note pass.
- `lint`, `start` and `new --status Ready` pass the repo root names; `ship` and the overlap check of
  `next`/`start` read Scope without this check, so tickets already in flight keep their entries.
- `docs/architecture/ticket-tracker.md` describes the rule.
- Scope widened openly to `tools/ticket/body.mjs`, `tools/ticket/commands/lint.mjs`,
  `tools/ticket/commands/new.mjs`, `tools/lib/git.mjs` (`topLevelNames`) and
  `tools/lib/git.test.mjs`; the issue's Goal states the measured rule.

## After merge

none

## Risks and deviations

- Measured against all 101 open issues (63 with a Scope): the rule newly refused 1, #868 (In
  review), for `fixtures/metrics/rounds/**` in the note of its `features/metrics-summary.md`
  bullet. #868's Scope bullet was split on the board, so nothing is refused now.
- The Goal's literal heuristic ("contains `/` or ends in an extension") would have refused 7 open
  issues: #820, #827, #832, #841 and #843 (Ready) and #868 and #881 (In review); the Goal was
  changed openly to the measured rule. No ticket fixture under `tools/` or `fixtures/` has a Scope
  note with a path.
- A second file at the repo root (no `/`) is not caught, since bare names like `package.json` are
  often relative to a fixture.

## Untested until merge

none
