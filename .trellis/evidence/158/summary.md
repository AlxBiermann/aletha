## Summary

Ticket #158 asked for a `## Scope` section that tools can read, so that #160 can keep two tickets
that change the same files apart. From now on every Scope line is a bullet with one backticked
path pattern and an optional note, and the ticket lint enforces it when a Ready ticket is filed
and when a ticket starts. Tickets filed before this change reaches `main` keep working as they
are: `lint` and `start` accept their old Scope and print a one-line notice saying how to rewrite
it, so nothing in the queue gets stuck.

## Changes

- Ticket lint checks `## Scope`: each line must look like ``- `tools/x.mjs` note``; prose, comma lists, absolute paths, `..`, braces or brackets, and a bare `none` are refused with the offending line.
- A note that starts with `shared:` marks a file several tickets may append to; #160 will not count two such entries as a conflict.
- Tickets created before this PR's merge commit keep their old Scope; `node tools/ticket.mjs lint` and `start` print a notice with the `gh issue edit` command instead of refusing.
- The issue template, the `groom-ticket` skill and the `main-red` issue that CI files now produce the new form; the `main-red` issue stays startable at any time.
- The policy validator and the Scope lint share one list of unsupported glob characters.
- `docs/architecture.md` explains the grammar and the transition, and that Scope is a promise: nothing compares a PR's files with it yet (follow-up #196).

## After merge

- Optional, before #160 starts: 13 Ready tickets still have an old-style Scope (#57, #105, #106, #107, #114, #116, #132, #159, #161, #165, #166, #168, #195). They keep working; whoever grooms or starts them can rewrite the Scope. This lists each notice:

      for n in 57 105 106 107 114 116 132 159 161 165 166 168 195; do node tools/ticket.mjs lint $n; done

## Risks and deviations

- The ticket first said `start` would refuse an old-style Scope after the merge. Measured over the 77 issues open before I started, 42 of the 57 lint-clean tickets (12 of 25 Ready; #195, filed since, makes 13) would have been refused, so I changed the ticket before starting: tickets older than the merge commit are accepted with a notice. The cut-off is read from git (the commit on `origin/main` that added `tools/ticket/scope.mjs`); if that ref is missing or stale, every ticket counts as old, which errs towards not blocking work.
- A bare `none` is refused: every ticket ships a PR that changes files.
- `tools/gate/checks/codeowners.test.mjs` was not in the original Scope; it copies `tools/lib/policy.mjs` into a scratch tree and now needs `tools/lib/glob.mjs` beside it. I added it to the ticket's Scope.

## Untested until merge

- The cut-off only takes effect once the merge commit is on `main`; before that every ticket counts as old. The unit tests cover the date comparison and the git lookup on a scratch repository.
- The new `main-red` issue body is written by the workflow on `main` only when CI fails there; a test rebuilds the body from the workflow file and lints it.
