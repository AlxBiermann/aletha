## Summary

Since #425, `pnpm promote` has refused to build. The new `trellis verify host` loads a skill's `app.mjs` and drivers with a dynamic `import()`, and the promote guard refuses every such import. Because of that, #391, #401 and the row swaps #396 to #398 could not promote. The guard now admits exactly that one import and still refuses every other one with the same message as before. A second test checks that no gate path ever runs the vendored CLI with `verify`. Nothing is promoted in this PR; #391 does that.

## Changes

- `tools/promote.mjs`: `promote` builds with a hidden source map, which leaves the bundle's bytes unchanged. The guard admits the one dynamic import only when that map attributes its line to `packages/cli/src/verify-skill/host.ts` alone, the line has exactly the expected text, and it is the only dynamic load from that file. Anything else fails as before with `the bundle loads modules outside itself: import(<expression>) on line N` and exit 1.
- `tools/promote.test.mjs` now uses the real bundler on small repos for each rejecting case: a second import in the host, the same expression in another file (also with a forged `// packages/cli/src/verify-skill/host.ts` comment), the forged comment without the host, and an unrelated `import(x)`. A text-fed case covers the host appearing twice.
- `tools/promote.test.mjs` builds the real CLI bundle as `pnpm promote --check` does, into a temp directory, and runs the guard on it. A product PR that adds a foreign import now fails in its own test run, not weeks later at a promote. Cost in three runs: 0.14 s, 0.14 s and 0.14 s for the build, and 150 ms, 166 ms and 166 ms for the whole test. One build is cheap enough that the cases do not need to share it.
- New `tools/lib/bundle-callers.test.mjs` finds every `runBundle`/`bundleCheck` call in `tools/` and `.omp/` in the raw text, every command line in `.trellis/gate.json`, `package.json`, `.claude/settings.json`, `.githooks/`, `.github/workflows/` and `.omp/` that runs the vendored CLI, and every `use` row of `.trellis/gate.json`. It parses no JavaScript: a call's subcommand comes either from a plain array literal written in the call, or from a pin. A pin holds the sha256 of each function the arguments pass through (or of the module's head), and how often a name occurs; the pinned call must occur once, inside its function. There are pins for `ratchet check`, `gate run` (with its `bundleArgs` helper), `hook stop`, and the runner's own `runBundle` and `bundleCheck`. The `BUILTINS` table is pinned by its sha256, with each built-in's `args` line. Anything else is unreadable and fails, and so is any use of the two runner functions other than a named import and a direct call. Each subcommand must be one of `gate run`, `hook stop`, `map lint`, `map drift`, `ratchet check`, `ratchet update`, or the built-ins `correct check`, `skills lint` and `gate codeowners`. A `verify` call fails with the reason: judged-tree code would run inside the judge.
- `docs/architecture/promote.md` states the rule, the one exception and its reason, why it uses the source map rather than the module comment, the second safeguard, and the alternative design that was not taken.

## After merge

none

## Risks and deviations
- Your choice first: this PR implements the exception. The alternative is to build the vendored bundle from a narrower entry that leaves out the `verify` commands. The guard would then stay absolute and the judge would be smaller, but "the promoted CLI" would no longer be the whole product CLI, and `tools/promote.mjs` would need a second entry. Merging this PR picks the exception. To pick the narrower bundle instead, ask for it on the PR.
- The guard does not use the bundler's `// <path>` module comment (the ticket's first suggestion), and it adds no marker line to `host.ts`. Any file can print such a comment through a template literal or a doc comment; the tests show this with the real bundler. The source map is rolldown's own record of which module produced each line, and source text cannot change it. Because no marker line was needed, `host.ts` and the `verify-drive` feature map are unchanged.
- The allow-list includes the three built-ins of `gate run` (`correct check`, `skills lint`, `gate codeowners`), so the row swaps #396 to #398 pass it. It leaves out `policy check`, which had been named beforehand as a likely entry, because no gate path calls it today.
- The caller test pins text by sha256. Any change to a pinned function, to the runner, or to the `BUILTINS` table in `packages/core/src/gate-config.ts` fails it, even a reworded `fix:` text, until someone updates the pin in this protected test; the failure prints the new hash. A change to the table therefore waits for a human, even though `packages/` changes otherwise merge on their own.
- Some things the test cannot catch and leaves to review:
  - A module that newly starts Node through `process.execPath`, `process.argv0`, `fork` or a `node` command changes the test's pinned list, but a new spawn inside a module already on that list, or in another form, is not caught.
  - How `gate run` builds a built-in's command line is not read, and neither is the `run` helper of `tools/lib/sh.mjs` that the runner calls.
- `pnpm promote --check` in this tree now builds both bundles. It exits 1 only with `promote: tools/vendor/trellis.mjs differs from a fresh build of packages/cli/src/bin.ts` (committed 713304 bytes, fresh 808733 bytes), while `eslint-plugin.mjs` is up to date. Promoting is #391.
- The guard's text matching is unchanged. As before, it does not look for `import.meta.resolve`, `new Function`, workers or `child_process` entry points.

## Untested until merge

- The new tests ran on macOS only. On the Linux runner they need rolldown's Linux binary, which the lockfile already provides for the existing plugin-bundle test.
