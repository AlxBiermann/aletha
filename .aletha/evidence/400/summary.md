## Summary

The ticket asked for the product check a repository puts into the group `evidence` (H-2). The CLI gets `aletha evidence check`, and the gate config gets the built-in `aletha/evidence` that runs it. The check reads the record of the ticket branch and judges it as data: it runs no proof and writes nothing to the working tree. Nothing changes for this repository's gate yet: its own row `evidence` stays Stage 0 (#403 switches it) and the vendored bundle is not promoted here.

## Changes

- `aletha evidence check` is red when the ticket branch has no `.aletha/evidence/<N>/evidence.json`, when the record is invalid (a missing transcript file, a stray file, no run), when a run did not pass against its stored transcript, or when a run's `changeHash` is not the branch's change key now. Each line names the record, the run and the command that captures it again.
- It prints `evidence ok: <n> run(s) of #<N>` when every run holds, and passes with the reason off a ticket branch and inside a proof run.
- It reads only the branch's own record (#229) and only under `.aletha/evidence/`: a folder under the former root `.trellis/evidence/` is no evidence (one test).
- Under the gate the branch prefix that makes a branch a ticket branch comes from the judge's `.aletha/policy.json` (the directory `gate run` is called from, `ALETHA_GATE_JUDGE`), as in Stage 0. A judged branch that changes `branchPrefix` in its own policy stays a ticket branch (the reviewer's blocker; two tests).
- Kept from Stage 0's gate check `evidence`: own record only, the record exists and parses with its folder, at least one run, exit code against `expectExit`, `expectOutput` against the transcript, the transcript file, the change key being current, the two passing skips. A test runs Stage 0's `checkRuns` and the product's rule on the shared cases and on failed and stale runs and asserts the same verdict per run.
- Left out on purpose, because they are this repository's own proof rules and stay in `tools/evidence.mjs` and Stage 0 (#402): the frozen `criteria.json` and the coverage of proof criteria, the `summary.md` lint and requirement, and the rule that no stored proof runs the test suite. The content key of #155 does not count as current in the product, where Stage 0 still accepts it.
- The gate config accepts `{ "id": "evidence", "use": "aletha/evidence" }`: static, green only with a line that starts with `evidence ok: `, default fix `aletha evidence run <P-id> "<claim>" -- <command>, or aletha evidence rerun`.
- `tools/lib/bundle-callers.test.mjs` (protected) pins the new table entry: its `args` line, the table's sha256, and `evidence check` on the allow-list of subcommands the gate may run through the bundle.
- The feature maps `evidence` and `gate-run`, the evidence driver, and `docs/architecture/gate-runner.md`, `repo-contracts.md` and `promote.md` describe the command and the built-in.

## After merge

none

## Risks and deviations

- Scope grew after `start` by files the goal needs: `packages/core/src/index.ts` (one export), `.agents/skills/verify-aletha/drivers/gate-run.mjs` (one line: the `known:` list in a refusal the driver asserts; started with `--allow-overlap`, granted by the orchestrator, because #465 changes other cases of that driver), `tools/lib/bundle-callers.test.mjs` and `docs/architecture/promote.md` (the allow-list sentence).
- The ticket said to recompute the pin in `tools/lib/bundle-callers.test.mjs`. The test also holds an allow-list of subcommands, and `evidence check` had to be added to it. I added it because the command loads no code from the tree it judges: it reads the policy, the record and the transcripts, and asks git with pinned diff options. Please look at that line.
- `evidence check` works on the git repository around the directory it runs in, like every `evidence` command; the built-ins `aletha/corrections` and `aletha/codeowners` read the judged directory itself. For a judged checkout both are the same. A judged tree that is a plain copy inside another repository would be judged by the outer repository's branch.
- Computing the change key stores blobs in git's object database (`git hash-object -w`), as Stage 0's key does. The working tree and the index are not written.
- The header comment above `BUILTINS` in `packages/core/src/gate-config.ts` still names only the older built-ins; the new entry carries its own comment, because that file is shared with #465.
- The driver of the feature `gate-run` does not run the built-in; tests in `packages/cli/src/gate/run-builtin.test.ts` do.
- A caller can force the check green, the first three as in Stage 0: any non-empty `ALETHA_EVIDENCE_RUN`, a detached `HEAD`, `GITHUB_ACTIONS=true` with a `GITHUB_HEAD_REF` that is no ticket branch, or, when the command is run by hand, an `ALETHA_GATE_JUDGE` that names a directory whose policy has another prefix (`gate run` sets its own over an inherited one). The job that judges a PR (H-2, #21) has to set these itself.
- Without `--root` the judge and the judged tree are the same directory, so a local `aletha gate run` reads the tree's own policy, as a local `pnpm gate` does.
- `packages/cli/src/gate/run-builtin.test.ts` now drops `GITHUB_ACTIONS`, `GITHUB_HEAD_REF`, `ALETHA_EVIDENCE_RUN` and `ALETHA_GATE_JUDGE` from the environment of all its tests, and the evidence driver takes the last two out of the CLI's environment while it drives: both run inside a proof run, where the marker would make every check pass unread.
- P8 names `pnpm gate --phase static`; it is captured as written.

## Untested until merge

- The tests ran on macOS only, once with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN`. The Linux runner would show whether `evidence check` reads the branch from `GITHUB_HEAD_REF` on a detached checkout the same way; that path is shared with `evidence rerun --check` and has no test of its own here.
- The built-in is not in the vendored bundle, so no gate of this repository runs it before a promote.
