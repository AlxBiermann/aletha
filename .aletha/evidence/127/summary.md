## Summary

The ticket tools no longer talk to the GitHub Project board directly: they go through a small
"tracker" that `.trellis/policy.json` picks. This repo's policy now says `github-project`, which is
today's board, so `new`, `next`, `start`, `ship` and `block` behave as before after the merge. The
second kind, `github-labels`, keeps status, priority and size as issue labels (`status:ready`,
`priority:p0`, `size:s`), which the GitHub App can write; it is the default for new repositories and
the one #130 switches this repo to. A new command copies the board into labels; it only reports
unless you add `--apply`.

## Changes

- Status, priority and size are read and written through one interface with two adapters; the
  same test scenarios run against both.
- Label tracker: one label per kind; an open issue without a status label is Backlog, a closed
  issue is Done; two status labels on one issue stop `next`, `start` and `new` with the issue
  number and the command that removes one, instead of a guess.
- `node tools/ticket.mjs migrate-labels` prints one line per issue it would change plus counts;
  `--apply` writes the labels, and a second run changes nothing.
- Both policy checks accept only `github-labels` or `github-project` for `tracker.adapter` and need
  `board.owner` and `board.number` only for the Project.
- Under the App identity, `start`, `ship` and the PR body say who updates the tracker (labels: the
  App; Project: your own login).
- `docs/architecture.md` has a new section "Ticket tracker" with the label rules and the GitHub
  calls per command for both adapters.

## After merge

- Before #130 starts (owner checklist step 5 on #29), in a terminal with your own `gh` login on an
  up-to-date `main`: run `node tools/ticket.mjs migrate-labels` and read the list, then
  `node tools/ticket.mjs migrate-labels --apply`. It creates the `status:`, `priority:` and `size:`
  labels the first time and writes them on the open issues; it never closes or reopens an issue.

## Risks and deviations

- Read-only dry run against this repository today: `dry run: 78 issues, nothing written`; up to
  date 0; skipped 50 (closed or Done), 0 in another repository; unmappable 0; every open issue is
  on the board. The 78 are 45 Backlog, 32 Ready and 1 In progress (#127 itself).
- Label names are lower case (`priority:p0`, `size:xs`), not `priority:P0` as the first ticket text
  had; GitHub ignores the case of label names anyway.
- A status change in the label tracker is two calls, add the new label and then remove the old one,
  so a label someone else adds meanwhile is never lost. A crash between them leaves two status
  labels; `next`, `start` and `new` then refuse and print the `gh issue edit` command that removes
  one. Running `ship` or `block` again repairs its own ticket; after an interrupted `start` or
  `new` the stale label has to be removed by hand, because the labels do not show which one is new.
- Setting Done in the label tracker closes the issue; after a merge `ship` does that only if the
  PR's `Closes #N` has not closed it yet.
- The tracker labels are process state, not a lock: anyone who can edit issues, the App included,
  can change them. No merge decision reads them.
- The label tracker refuses a repository with 1000 or more open issues instead of reading a cut
  list.
- `cmdShip` in `tools/ticket.mjs` is still far over the size limits; this branch changes two lines
  in it and leaves splitting it to #105. `cmdNew` and `cmdStart` were split and are within limits
  now.
- Follow-up #177 (Backlog): a dependency-cruiser rule so that only `tools/ticket/tracker/` can
  import an adapter; today a `grep` in this ticket's proof checks it.

## Untested until merge

- The label tracker has not yet run against GitHub: creating labels, adding and removing them and
  closing an issue are tested only against a stub `gh`, because this ticket must not change live
  labels. The first real run is your `migrate-labels --apply`.
- The App permission named for the label calls (Issues: Read and write) comes from GitHub's
  documentation, not from a call the App made.
