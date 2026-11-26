## Summary

Ticket #110 bundles four small changes to the correction loop's command line code and its docs
(folded from #318, #319 and #349). `aletha correct add` no longer writes a line that the queue
already holds, which used to leave a queue every later `correct` command and `gate:corrections`
refused. The two GitHub fetch commands and the `correct` commands now share their helper code
instead of carrying copies, with the same output as before. The docs and the `propose` refusal now
name the `setup` command that installs offline on CI.

## Changes

- `aletha correct add` run twice with the same class, source and note on one day exits 1 with `correct add: line <n> of <file> is already this entry; nothing written` and leaves the queue byte for byte unchanged (item 1).
- `metrics fetch` and `correct fetch` share one place for the option checks before the token, the `--repo` default from `origin`, the default `--out` and the write through a temp file: `packages/cli/src/github/snapshot-fetch.ts` (item 2). The API base and token rules stay in `checkApiUrl`, `githubToken` and the client.
- The `correct` commands share one refusal class, one git runner and one queue reader in `packages/cli/src/correct/queue.ts`; every refusal text stays as it was (item 3).
- `docs/architecture/correction-loop.md`, the `correct-propose` feature map and the `fix:` line of a failed `setup` in `correct propose` name `pnpm install --frozen-lockfile --offline --ignore-scripts --trust-lockfile` and say that the cited commit's packages must be in the store (item 4).
- The `correct` driver runs the same `add` twice and expects the refusal.

## After merge

none

## Risks and deviations

- Scope grew after `start` by `packages/cli/src/correct/propose-verdict.ts` and the `correct-propose` driver: the `fix:` line of a failed `setup` named the same command without `--trust-lockfile` as the two documents of item 4.
- A git that cannot start at all now makes both fetch commands print `<command>: cannot run git: <reason>`; before, `metrics fetch` printed `metrics: cannot run git: …` and `correct fetch` went on as if there were no repository and asked for `--repo`. One shared step cannot keep both, and a refusal that names the cause is the clearer one; `packages/cli/src/github/snapshot-fetch.test.ts` covers it.

## Untested until merge

- The proofs and tests ran on macOS only; the Linux `gate-exec` runner has not run them, because Actions starts no jobs until 2026-12-01.
