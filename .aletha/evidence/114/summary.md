## Summary

Ticket #114 asked for a gate check that stops new dead code. The new check `dead-code` turns the
gate red when a file in `packages/` or `tools/` is reached by no entry point, or when an export is
imported by nothing (or only by tests) and its own module does not use it; each finding names the
file, the symbol and the fix. It runs in the static phase (stop hook, pre-push, CI's `gate` job)
and needs no new dependency: it reads the code with the TypeScript parser the repository already
installs. Three timed runs took 1.0, 1.0 and 1.1 s with the machine at a load of 8 (0.4 s each at
a lighter load); parsing the 353 files is most of it. Files that run on their own (bins, scripts,
tests, test helpers) are listed with a reason in `tools/gate/checks/dead-code.json`, a protected
file, so an exception is always a change you merge.

## Changes

- New gate check `dead-code` (`tools/gate/checks/dead-code*.mjs`): parses every module of
  `packages/` and `tools/` with `ts.createSourceFile` (syntax only, nothing of the tree runs),
  follows uses from each module's top-level code through declarations and imports, and reports
  unused files, files only tests reach, unused exports, exports only tests use, and CommonJS
  modules it cannot judge. Type-only exports count like values; recursion, cycles of dead code
  and comments keep nothing alive.
- Entry data `tools/gate/checks/dead-code.json`: analysed globs, skipped `tools/vendor/**`, and 36
  entries, each with a kind and a reason; a glob that matches no file is red. No inline ignore
  exists.
- Removed today's three dead exports: the re-exports `GateRunOptions` (`packages/cli/src/gate`) and
  `readSummary` (`packages/cli/src/metrics`, its test now imports `summary.ts`), and
  `criteriaHash` (`tools/ticket/criteria.mjs`; the tests hash `normaliseCriteria` themselves).
- Seven test helpers that only tests reach are entries: six `support` files and the tracker tests'
  stub `gh` as `public` (the script it writes reads `runStub` by URL).
- Wiring: the `CHECKS` entry in `tools/gate/run.mjs`, its `.trellis/gate.json` row, `LEFT_TO_CI`
  in `tools/ticket/commands/ship-gate.test.mjs`, the `AGENTS.md` rule row `gate:dead-code`, and a
  `dead-code` paragraph in `docs/architecture/gate.md`.
- Five feature maps whose covered files changed (`gate-codeowners`, `gate-protected-paths`,
  `metrics-changes`, `metrics-fetch`, `metrics-summary`) note the rule and were driven again.

## After merge

none

## Risks and deviations

- The ticket first named knip; it was replaced before `start` (in the ticket): knip 6.48.0 resolves
  to 62 packages, 44 of them per-platform native bindings, and loads tool configs through `jiti`.
- Lenient where names repeat: a name referenced inside a declaration counts as a use of the
  top-level declaration of that name, without scope analysis, so a local variable of the same
  name can keep a dead export alive.
- JSDoc is never read: an export that a `.mjs` file names only in a JSDoc type
  (`@param {import("./x.mjs").Foo}`) is reported as unused. The ticket's "a type annotation keeps
  it" holds for TypeScript types only; `tools/` is not type-checked, so its JSDoc types are
  comments, and a comment must not keep code alive. None exists today.
- An export used only by its own live code is not reported (about 60 today, mostly types in
  function signatures): the check is about dead code, not about `export` keywords.
- An export read only through a string (a generated script) needs a `public` entry, as the stub
  `gh` has.
- Scope grew by `tools/gate/gate-json.test.mjs`: its rejecting case used `dead-code` as the name
  of a check that did not exist yet; it now says `new-check`.
- Criteria changed after `start`: P1 to P6 run in a `--git` copy, since the check lists the tree's
  files through git like `repo-files` and `secrets`; the plain copy is no git repository.
- `readSummary` left the metrics module entry; `trellis level` (#23) adds it back when it imports
  it.

## Untested until merge

- CI's `gate` job judges with the default branch's `tools/`, so this PR's own CI run does not run
  `dead-code`; its first CI run is on `main` after the merge, with TypeScript loaded from the
  judged tree's `node_modules` on the Linux runner.
