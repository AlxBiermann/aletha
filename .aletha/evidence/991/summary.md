## Summary

`ticket.mjs lint`, `start` and `new --status Ready` now refuse a `## Scope` bullet whose note names
a second repo path: the error quotes the line and says `names a second path in its note. Fix: one
path per bullet`. Before, such a path sat in the note unseen: `ship` reported it as outside Scope
(#868) and the overlap check never saw it. Notes with rule ids, package names, flags or paths
relative to something else stay valid.

## Changes

- A note's code span counts as a second path when it is a glob with a `/` whose first segment is a
  name at the repo root, and no glob of the same Scope covers it (`tools/ticket/scope.mjs`).
- `aletha/no-swallowed-catch`, `@aletha/core`, `--schema 3`, `references/x.md` and bare
  `package.json` in a note pass.
- `lint`, `start` and `new --status Ready` pass the repo root names; `ship` and the overlap check of
  `next`/`start` read Scope without this check, so tickets already in flight keep their entries.
- `docs/architecture/ticket-tracker.md` describes the rule.
- Scope widened openly to `tools/ticket/body.mjs`, `tools/ticket/commands/lint.mjs` and
  `tools/ticket/commands/new.mjs`, which pass the root names; the issue's Goal states the measured
  heuristic.

## After merge

none

## Risks and deviations

- Measured against all 101 open issues (63 with a Scope): the rule newly refuses 1, #868 (In
  review, already started), for `fixtures/metrics/rounds/**` in the note of its
  `features/metrics-summary.md` bullet. It only shows if #868 is linted or started again; the fix
  is to list that glob as its own bullet or drop its backticks.
- The Goal's literal heuristic ("contains `/` or ends in an extension") would have refused 7 open
  issues, 5 of them Ready (#820, #827, #832, #841, #843), plus #868 and #881; the Goal was changed
  openly to the measured rule. No ticket fixture under `tools/` or `fixtures/` has a Scope note
  with a path.
- A second file at the repo root (no `/`) is not caught, since bare names like `package.json` are
  often relative to a fixture.

## Untested until merge

none
