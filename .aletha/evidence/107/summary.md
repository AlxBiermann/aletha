## Summary

The rule table in `AGENTS.md` names an enforcer for every rule, and the gate check `agents-md` makes sure each enforcer is real. For hooks (`hook:stop`, `hook:command-guard`) it only looked for the script name as text, so a comment, an unrelated setting or an argument of another hook's command was enough to keep the table green while the hook was off. Now a hook counts only when it is really registered in both harness files this repo ships: Claude Code's `.claude/settings.json` and the omp extension `.omp/hooks/pre/trellis.ts`. The ticket also tightens the tests of the corrections check and removes code and a test fixture nothing used.

## Changes

- `hook:<name>` in the rule table now needs `tools/hooks/<name>.mjs`, a hook entry in `.claude/settings.json` that runs it with `node` as a plain command (no option before the script, no redirection, pipe or chaining), no `"disableAllHooks": true` there, and a reference to it in the code (not a comment) of `.omp/hooks/pre/trellis.ts`.
- Each harness file without the hook is its own error line naming the token, the file and the entry to add, or to drop the token.
- The real rule table stays green: both hooks are wired in both files today.
- The tests of the corrections check compare every error message whole instead of only its line prefix.
- Eight exports nothing imported are gone, and the CLI tests use the shared policy fixture `fixtures/policy/invalid/` instead of a second copy under `packages/cli/fixtures/`.
- `docs/architecture.md` describes how the enforcer tokens are checked and what the omp check cannot see.

## After merge

none

## Risks and deviations

- The omp extension is TypeScript and the Stage 0 tools have no parser, so a small lexer strips comments and reads string literals. It cannot tell whether a `pi.on(…)` handler actually uses the referenced path, and a quote inside a regular expression literal could mislead it (the file has none).
- For Claude Code the check does not judge which hook event an entry sits under, its `matcher` (one that matches no tool still counts), or whether the arguments after the script are the right ones.
- #246 deletes `tools/hooks/stop.mjs`; it must replace the `hook:stop` token in the stop-gate row, or this check turns red. Its Scope already lists that cell.
- `.trellis/baseline.json` is lowered by one complexity count: the hook logic left `agents-md.mjs`.
- The proof criterion for the corrections test no longer greps for `split(": ")[0]` only but also for partial matchers; the ticket was tightened before `start`.

## Untested until merge

- In CI, the `gate` job judges this PR with `main`'s version of the `agents-md` check; the new version runs there only after the merge. Its tests and the three rejecting proofs run with the PR's code in `gate-exec`.
