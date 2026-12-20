## Summary

#1135 asked for an explicit, private way to capture the review text and diff hunk of human review thread starts on agent pull requests, without changing what a plain `aletha correct fetch` asks GitHub or writes. `aletha correct fetch --with-review-context --out <new file>` now writes the schema-2 screening snapshot of #1130 into a new owner-only file under `.aletha/.cache/corrections/`, and only when the policy committed on `origin/main` opts in with a `decisionModel` the caller can reach. `aletha correct collect --github` reads such a file as metadata only. No repository opts in through this PR, and nothing asks a decision model.

## Changes

- Plain `correct fetch` sends the same three GraphQL queries byte for byte and writes the same file and output, also with a `decisionModel` and a hosted key in the environment.
- `--with-review-context` refuses before any request in CI, the gate, a proof run and local task mode; without a valid, self-protecting policy on `refs/remotes/origin/main` that names a `decisionModel`; when `refs/heads/main` (the history `collect` reads) or the work tree has another `decisionModel` (a branch cannot add or change the opt-in); when `origin` or `--repo` is not the policy's `board.repo` or `--api-url` is not `https://api.github.com` (a loopback stub is allowed for tests); and without access to the model.
- `decide` gains `decisionAccess(policy, env)`: the same resolution `decide` uses, returning only the provider or the skip reason, with no request, client, URL, credential or accounting event; a `local` model reads no hosted key.
- `--out` must be a new, untracked, git-ignored file under `.aletha/.cache/corrections/` other than `github.json`, with no `..` segment and no link on the way. It is published whole through an owner-only temp file hard-linked into place, never over anything, after checking again that its folder was not swapped during the fetch, with no temp file left on failure.
- During a capture, GitHub's own error messages are withheld (they may quote review text); a rate limit writes only complete days and their contexts.
- `collect --github` reads a schema-2 file through the strict envelope reader and queues exactly what the schema-1 snapshot inside it gives; its refusals mask unknown key names, and invalid JSON of either schema no longer prints the parser's excerpt of the file.
- `--help` of `correct fetch` and `docs/architecture/correction-github.md` say what the file holds, how to remove it, and that passing it to an opted-in collection can disclose its text to the configured provider. The `correct-fetch` drive covers capture, refusal and collection against loopback stubs; the `correct`, `correct-propose`, `correct-suggest` and `decide-doctor` maps record their re-drives.

## After merge

none

## Risks and deviations

- `collect --github` on a file that is not JSON now prints `SyntaxError: not valid JSON` (plus the position when the parser names one) instead of the parser's message, also for schema-1 files: the parser quotes part of the file, which for a capture can be review text. The existing assertion still holds.
- For a schema-2 file `collect --github` reads the policy before checking the file, so a missing policy is reported first; schema-1 files keep their refusal order.
- A capture accepts a loopback `--api-url` besides `https://api.github.com`, so tests and drives can use a local stub; any other host, a GitHub Enterprise Server too, is refused.
- The CI, gate and proof markers, the hardened git and the committed-policy read repeat what the evidence audit (#1109) does in `packages/cli/src/evidence/audit-source.ts` and `audit-git.ts`; sharing them means changing those files, which are outside this ticket's Scope.
- A folder the capture creates under `.aletha/.cache/` stays (empty, owner-only) when the write then fails; a process killed between the write and the cleanup can leave an owner-only `.<name>.<hex>.tmp` beside the destination.

## Untested until merge

- The capture has never been sent to the real GitHub API or run against a real decision model; tests and drives use synthetic pages, injected transport and loopback stubs only, as the ticket asks.
