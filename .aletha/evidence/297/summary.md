## Summary

The architecture text now lives in one file per area under `docs/architecture/`, but comments, messages and instructions in protected files still cited sections of the old single file (`docs/architecture.md, "<section>"`). Each of those 32 places now names the section file that holds what the sentence is about, and `groom-ticket` tells groomers to list that section file, not the index, in a ticket's Scope. Text only: no check, workflow step or tool behaves differently.

## Changes

- `groom-ticket`: step 1 reads the index and the section files of the areas the ticket touches; step 3 says a ticket that changes the architecture text lists `docs/architecture/<area>.md`, not the index.
- `verify-aletha`: the folder `features/` is the list of features; a new feature no longer adds a row to `features/README.md` (the description, the opening paragraph and the "new feature" paragraph).
- `AGENTS.md`: the worktree, parallel-work, agent-session and rollback references name `worktrees.md`, `parallel-work.md`, `agent-sessions.md` and `agent-identity.md` (where "Rollback" really is).
- Comments in `.gitattributes`, six workflows, `vitest.config.ts` and fourteen files under `tools/` name their section file.
- Messages: the `boundaries` fix in `tools/gate/run.mjs` and `.aletha/gate.json` (kept identical) points at `packages.md`; the "no App config" error at `agent-identity.md`; `ship`'s hint about an uncounted bot approval at `code-owner-enforcement.md` ("Transition"); the `ruleset-drift` issue text at `ruleset.md`; the `see` of the Actions override in `.aletha/policy.json` at `this-repo.md` and `actions-out-of-minutes.md`.

## After merge

none

## Risks and deviations

- The ticket was rewritten before `start` to what was still true on `main` at 4cc3d20: 14 more stale pointers had appeared since it was written (a third comment in `gate.yml`, `audit.yml`, two in `metrics.yml`, `vitest.config.ts`, `.aletha/policy.json`, `tools/ci/metrics-fetch.mjs`, `tools/ci/workflow-yaml.mjs`, `tools/ci/metrics-workflow.test.mjs`, four `tools/identity/` files); `eslint.config.ratchet.js` no longer had one; the `groom-ticket` part was cut to the one Scope instruction (the index already says when it changes), so the blocker #292 was dropped.
- The `ruleset-drift` workflow's `echo` that files the drift issue is message text, not a comment; it now prints the new path on two lines.
- Changing the comment in `tools/identity/container/Dockerfile` changes the image tag (the hash of that file), so the next `--container` session builds the image once more.
- Agent-path files with the same stale pointers (drivers, feature maps, `packages/**`, the reference fixtures' `smoke.mjs`) are #296's, not this ticket's; the vendored bundle still carries two old pointers until the next promote.
- Two `gate.yml` comments point at `security-checks.md` ("Which event runs which job") instead of the `evidence.md` the ticket's Goal names: the reviewer found that file holds the reasoning, `evidence.md` only mentions it.

## Untested until merge

- The six changed workflows (comments, and one `echo` in `ruleset-drift.yml`) run on GitHub Actions for the first time after 2026-12-01; `actionlint` and `zizmor --offline` found nothing locally.
