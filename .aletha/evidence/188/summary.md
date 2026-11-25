## Summary

Since the switch to the GitHub App, `ship` could not arm auto-merge: it asked GitHub to author the squash commit with the bot's address, and GitHub refuses that for a bot because a bot has no verified email (PR #187 stuck on this). `ship` now asks GitHub to arm auto-merge, or to merge in `poll` mode, without naming an author address. By GitHub's documentation a squash commit is authored by whoever opened the PR, which is the App, so the bot should still be the author; whether GitHub then arms and merges is first seen on the next App PR. When GitHub refuses a merge call, `ship` shows GitHub's message, says the PR is open and auto-merge not armed, points to `node tools/identity/app-token.mjs check` instead of `gh auth status`, and leaves the ticket In review instead of In progress.

## Changes

- The `gh pr merge` call of `ship` carries no `--author-email` under any identity, in `native` and `poll` mode; under the shared login the call is the same as before.
- A refused `gh pr merge` call (GitHub's answer, a denied permission, a rejected or unmintable token) ends `ship` with the cause and a next step that names the PR's state; under the App it always names `node tools/identity/app-token.mjs check`, under the shared login `gh auth status`.
- After a refused merge call the ticket stays `status:in-review` with its open PR; every other refusal after the PR exists still moves it back to In progress.
- `docs/architecture.md` explains why no author address is passed, with GitHub's documentation and changelog as sources, and marks the bot as squash author as unverified until the first merged App PR.

## After merge

none

## Risks and deviations

- Item 3 of the ticket (drop "once #154 lands" from `AGENTS.md`) needed no change: the clause is in no file and no commit; the proof still checks for it.
- GitHub documents no rule that an App without a verified email may arm auto-merge at all, or that the squash author will be the bot's noreply address; both rest on GitHub's answer on PR #187 and the docs on PR authors, so the first App merge is the test.
- The PR body still says the squash commit is authored by the bot's address; that matches the docs but is unverified until the first App merge.

## Untested until merge

- Arming auto-merge as the App without an author address, the wait for the merge, the status change to Done, and `git pull` on `main` after an App merge have not run live yet; the re-ship of #172 after this merge runs them first (the orchestrator does it and records the squash commit's author on #29).
