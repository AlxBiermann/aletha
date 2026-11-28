## Summary

The ticket folded three gaps in what the gate and the promote guard accept. The built-in `aletha/skills` now lints the judged folder's own skills (`skills lint --root .`), not those of a git repository around it. Stage 0's `skills` check reads a stated frontmatter subset: a ` # …` comment is no description text, a duplicate key is refused with both lines, and anything outside the subset is refused with its line. The `pnpm promote` guard also refuses code that compiles text or starts Node with another script, admitting exactly the 7 such lines today's CLI bundle holds.

## Changes

- `aletha skills lint --root <dir>`: the named folder is the repository whose `.agents/skills` is linted and whose paths are printed; without `--root` nothing changes.
- The built-in `aletha/skills` runs `skills lint --root .`, so `gate run --root <judged>` lints the judged folder; the pinned args line and the table's sha256 in `tools/lib/bundle-callers.test.mjs` are recomputed.
- Stage 0's frontmatter reader (`tools/gate/checks/skills.mjs`) reads top-level `key: value` lines with a plain value (` #` starts a comment), a whole quoted value (a comment may follow), or an empty value or block scalar with indented lines below; it refuses a duplicate key (`line 4: `description` is a duplicate key (first on line 3)`), an indented line below a one-line value, a value starting with a YAML indicator, and text after a closing quote.
- The cases README lists one difference less: `description--comment` agrees now; `frontmatter--duplicate-key` differs in wording only.
- `foreignImports` refuses `import.meta.resolve`, `Function`, `eval`, `Worker`, `fork` (a call or taken as a value), `execPath`, `argv0` and `process.argv[0]` in code, never in string or template text or comments (new module `tools/promote-code.mjs`); it admits 7 lines, each by its module in the source map and its exact text: the CLI starting itself (3), zod's JIT (2), commander's executable-subcommand launcher (2).
- The guard's refusal reads `the bundle loads code from outside itself: …` (was `loads modules`).

## After merge

- The vendored bundle still runs `skills lint` without `--root` until the next promote; one is due: `pnpm promote`, then commit `tools/vendor/aletha.mjs` in a promote PR (`pnpm promote --check` already reports `differs` on `main` for #296's texts).

## Risks and deviations

- Scope gained, after `start`: `packages/core/src/gate-config.test.ts` (its planned command of `aletha/skills` changes) and `tools/gate/launch.test.mjs`, `tools/hooks/stop.test.mjs`, `tools/hooks/omp-extension.test.mjs` (their temp checkouts copy the promote modules, now also `tools/promote-code.mjs`; the pre-push gate found it).
- Started with an overlap granted by the orchestrator: #209 also changes `packages/core/src/gate-config.ts`, `packages/cli/src/gate/run-builtin.test.ts` and `.agents/skills/verify-aletha/features/gate-run.md`; this PR ships second.
- `tools/lib/bundle-callers.test.mjs` lists `tools/promote-code.mjs` among the modules that name a way to start Node: it names those forms as the guard's data and starts nothing.
- The guard is a text search: `globalThis["Fun" + "ction"]`, a `.constructor` chain, `node:vm`, `const [node] = process.argv` and a spawn of `node` by name are not seen; none is in either bundle today. The promote PR's review of the source diff stays the control. The ticket's Goal named a `fork(` call; the guard refuses the identifier `fork` (also taken as a value), after the review found the value form getting through.
- The admitted dependency lines are pinned by their exact text: a zod or commander update that changes one of them fails `pnpm promote` until a human re-pins it in `tools/promote-code.mjs`.
- The product's frontmatter parser (`parseScalar` in `packages/core/src/feature-map.ts`) keeps the quotes of a quoted value followed by a comment (`name: "qname" # c` reads `"qname"`); not fixed here (outside Scope), reported to the orchestrator.

## Untested until merge

- The Linux runner has not run the new tests and proofs; they ran on macOS only, once with a scrubbed environment.
