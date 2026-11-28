## Summary

Three small fixes, folded from #177, #118 and #426. The gate now refuses code outside
`tools/ticket/tracker/` that imports a tracker adapter directly instead of going through
`trackerFor(policy)`. The `AGENTS.md` row about the branch prefix names all three places the lint
rule covers. An architecture doc names the test file the tests actually live in now.

## Changes

- `.dependency-cruiser.cjs` has a new rule `tracker-entry-only`: a module outside `tools/ticket/tracker/` may import only `index.mjs` (the interface) and `migrate.mjs` (the label migration) from that folder; anything else turns the gate check `boundaries` red with `error tracker-entry-only: <from> → <to>`. The imports from outside that folder today all point at those two files: `actor.mjs` and five commands import `index.mjs`, `migrate-labels.mjs` imports `migrate.mjs`. The rule is also green on the tree of open PR #562 (#556).
- `docs/architecture/ticket-tracker.md` names the rule under "Interface".
- `AGENTS.md`: the branch-prefix row now names `tools/`, `packages/` and the scripts and drivers under `.agents/skills/`, still enforced by `gate:lint`.
- `docs/architecture/gate-exec-time.md` names `tools/ticket/commands/scenarios.test.mjs` instead of the removed `tools/ticket.test.mjs`; every other backticked path in that file exists.

## After merge

none

## Risks and deviations

- `.dependency-cruiser.cjs` and `AGENTS.md` are protected, so this PR waits for your merge.
- The ticket's Scope overlapped #556 on `docs/architecture/ticket-tracker.md`; started with `--allow-overlap` as the orchestrator granted. The two PRs edit different parts of that file.
- The `boundaries` check's `fix:` line still points at `docs/architecture/packages.md` for every rule; the rule name and its comment in `.dependency-cruiser.cjs` say what to do.
- A file under `tools/ticket/tracker/` reached from outside it through another module (for example a test helper re-exporting `stub-gh.mjs`) is not caught; the rule judges direct imports only, as dependency-cruiser does.
- `boundaries` cruises only `tools/` and `packages/`, so a script or driver under `.agents/skills/` that imported an adapter would pass; none does today, and the doc says which folders the rule covers.

## Untested until merge

none
