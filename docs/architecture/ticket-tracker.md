# Ticket tracker

The ticket tools (`tools/ticket.mjs`: `new`, `next`, `start`, `ship`, `block`, `migrate-labels`)
keep a ticket's Status, Priority and Size in a tracker that `tracker.adapter` in
`.aletha/policy.json` names (#127, owner decision D1 on #29). Both validators accept exactly
`github-labels` (also when the key is absent), `github-project` and `local`, require `board.owner`
and `board.number` only for `github-project`, and require `board` unless the tracker is `local`.
`local` is the product's task store (local mode, [local-mode.md](local-mode.md)): `trackerFor`
and the context of every ticket command refuse it before anything reads `board`, since
`tools/ticket.mjs` keeps tickets on GitHub.

- **Interface.** `trackerFor(policy)` in `tools/ticket/tracker/index.mjs` returns the adapter;
  its registry there is the only code that knows the adapters, and nothing outside that folder
  imports one: the dependency-cruiser rule `tracker-entry-only` (`.dependency-cruiser.cjs`, gate
  check `boundaries`, which cruises `tools/` and `packages/`) lets code outside it import only
  `index.mjs` and the label migration `migrate.mjs`. An adapter has `name`, `repo`, `where`,
  `settleMs` and `fields()` (Status, Priority, Size names in board order), `option(field, name)`
  (an unknown name refuses with
  `unknown <field> "<name>"; existing: …`), `rank(field, name)` (unset last), `items()` (tracked
  issues of `board.repo` with `ref`, `number`, `title`, `state`, `status`, `priority`, `size`),
  `item(number)`, `add(issue)`, `set(ref, option)`, `ensureStatus(number, url, option)` (re-read,
  write only when different) and `addCommand(issue)`. A further adapter (Linear, Jira, a hosted
  hub) is a file in that folder, an entry in the registry, and its name in both validators;
  `tools/ticket/tracker/contract.test.mjs` runs the same scenarios against every adapter.
- **`github-project`** (`github-project.mjs`): a GitHub Project's single-select fields, read over
  GraphQL (one point per 100 items) and written with `gh project item-add`/`item-edit`, always as
  the ambient login. An App cannot use a user-owned Project: GitHub's REST endpoints for items of
  a user-owned project do not accept App installation or user tokens or fine-grained tokens
  ([GitHub: project items](https://docs.github.com/en/rest/projects/items)), Apps get only an
  organization "Projects" permission
  ([GitHub: App permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)),
  and a user-owned project with private-repository items needs a classic token with `project` and
  `repo` ([gh-aw: projects](https://github.github.com/gh-aw/reference/auth-projects/)). It suits
  organization-owned Projects and the owner's token; a failed query's hint names
  `tracker.adapter`.
- **`github-labels`** (`github-labels.mjs`): labels on the issues of `board.repo`, written as the
  identity of the ticket tools (the App under `identity.agent: "app"`; Issues: Read and write).
  Status `status:backlog`, `status:ready`, `status:in-progress`, `status:in-review`; `Done` is a
  closed issue, whatever its labels; an open issue without a `status:` label is `Backlog`; writing
  `Done` closes an open issue and removes its `status:` labels; a close that fails is decided by
  one more read of the issue (#268): closed (GitHub closed it for the merged PR meanwhile) counts
  as done and `ship` prints one line saying so before `merged:`, still open refuses. Priority
  `priority:p0`…`p2` (rank P0 < P1 < P2 < unset), Size `size:xs`…`size:xl`. Names compare
  case-insensitively, as GitHub's do; none collides with the other labels (`needs-grooming`,
  `needs-human`, `tracker` for parent tickets, `main-red`, `protected-paths`, `correction`, the
  module labels). An unknown name is refused before any GitHub call. A label the repository lacks
  is created on its first write (`gh label list` once per writing process, then
  `gh label create --force` with a fixed colour and description).
- **One label per dimension.** A write adds the new label
  (`POST /repos/{owner}/{repo}/issues/{n}/labels`), then removes each other label of the dimension
  (`DELETE …/labels/{name}`; GitHub's `Label does not exist` counts as removed). One
  `PUT …/labels` replacing the set would need a read first and silently drop a label someone added
  meanwhile (CI's `main-red`, a human's `needs-human`). A crash between the calls leaves two
  `status:` labels: `items()` and `item()` refuse while any open issue has two labels of a
  dimension or an unknown `status:`, `priority:` or `size:` label, naming the issue and the
  `gh issue edit … --remove-label` command, so `next`, `start` (and its WIP count) and `new` stop
  instead of counting wrong. Between the calls of a healthy write the issue shows the same pair, so
  when every problem a read finds is two names of the model in one dimension, `items()` (the whole
  list) and `item()` read again up to 3 times, 3 s apart, and refuse only when a pair is still
  there (`seen on 4 reads over 9 s`); any other problem refuses at the first read (#314).
  `ensureStatus` repairs the issue it writes without reading through `items()` or `item()`, so
  `ship` and `block` finish their own ticket's interrupted change when run again; for an
  interrupted `start` or `new`, the stale label is removed by hand, because the labels alone do
  not show which of the two was added last.
- **Process state, not a security boundary.** Anyone with Issues write access, the App included,
  can set these labels, as anyone with Project access can move a card. Nothing that decides a merge
  reads them (`protected-paths`, the ruleset and `CODEOWNERS` do). `trustedMainRed` keeps counting a
  `main-red` label only on an issue the Actions bot filed. Likewise a label never makes a stranger's
  issue work (#735): `trustedAuthor` lets `next`, `start` and the grooming pick take only an issue
  the code owner or the acting identity wrote (the App's bot under `identity.agent: "app"`, the
  ambient login under `shared`, where an App-written ticket is refused); `next` skips any other
  with a `skip` line, and `start` refuses it until the owner files its text as his own ticket.
- **Ticket `## Scope`** (#158). Every non-blank line of a ticket's `## Scope` is a bullet
  `` - `<glob>` `` with an optional note after whitespace; only the first code span of a line is
  the glob, and a note starting with `shared:` marks an append-only seam (a registration line, a
  lowered baseline) that another ticket may touch too. A glob is repo-relative with the policy's
  subset (`*` and `?` within a segment, `**` as a whole segment; `UNSUPPORTED_GLOB` in
  `tools/lib/glob.mjs` is the one definition of what both reject) and has no whitespace, leading
  `/`, empty segment, or `.` or `..` segment. At least one bullet is required; a bare `none` is
  refused, since every ticket ships a PR that changes files (`.aletha/evidence/<N>/**` is
  implicit). Protected paths may be listed; the lint says nothing about them. `parseScope` in
  `tools/ticket/scope.mjs` reads it, `lintTicketBody` reports each bad line, and the lint runs
  where it always did: `new --status Ready`, `lint <N>` and `start`. `ship` and `coverage` never
  lint the body. CI's `main-red` issue (`.github/workflows/gate.yml`) lists `` - `**` ``, so it
  stays startable.
  - **One path per bullet** (#991). The lint refuses a bullet whose note names a second path:
    `"## Scope" line "<line>" names a second path "<span>" in its note. Fix: one path per bullet`.
    A note's code span reads as a repo path when it is a glob of the subset above with a `/` whose
    first segment is a name at the root of `HEAD`'s tree (`topLevelNames` in `tools/lib/git.mjs`:
    `git ls-tree`, so `node_modules` and untracked folders never count); it counts only when no
    glob of the same Scope overlaps it, so a feature map's `covers` glob in a note next to a bullet
    for a file it matches stays valid. Rule ids (`aletha/no-swallowed-catch`), packages
    (`@aletha/core`), flags (`--schema 3`), paths relative to something else (`references/x.md`)
    and bare file names (`package.json`) stay valid notes, so a second file at the repo root is not
    caught. `ship` and the overlap check of `next` and `start` read Scope without this check, so a
    ticket already in flight keeps the entries it started with.
  - **Transition.** Tickets filed before the grammar keep their prose Scope: an issue created
    before the committer date of the commit on `refs/remotes/origin/main` that added
    `tools/ticket/scope.mjs` (`addedAt` in `tools/lib/git.mjs`) passes with a Scope that does not
    parse, and `lint <N>` and `start` print a line
    `#<N>: notice: "## Scope" predates the Scope grammar (…); accepted as written. …` that names
    the first problem and the `gh issue edit` command. With no such commit on that ref (before the
    merge, or no `origin/main`) or no creation time, every issue counts as older, so the queue
    never waits for a rewrite; a stale `origin/main` (the main checkout's `start` lints before its
    `git fetch`) errs the same way, and `start --worktree` prints the notice twice, once per
    checkout. A ticket file of `new --status Ready` has no issue yet and always meets the grammar.
    Legacy Scopes are rewritten when groomed or started; nothing converts them in bulk.
  - **A promise, reported, not enforced.** The parsed Scope is what the ticket says its PR will
    change, read by tools that plan work (`next` and `start` keep tickets with overlapping Scope
    apart, see [Worktrees](worktrees.md), [Parallel work](parallel-work.md)). Before it pushes,
    `ship` compares the branch's changed files (`changedFiles` against `origin/main`) with it
    (#196, `scopeReport` in `tools/ticket/scope.mjs`): the same `parseScope` and the same glob
    subset as the overlap check, case ignored, with `.aletha/evidence/<N>/**` (the bundle `ship`
    commits itself) always in Scope. It prints `ship: outside Scope: <file>` per file outside,
    and the PR body's `## What you need to do` gains one item naming them. A Scope that does not
    parse (a legacy prose one) or a missing section is not compared: one line
    `ship: outside Scope not checked: …` says so. It is a report only: `ship` never refuses for
    it, and the merge path stays decided by
    the diff (`protected-paths`, `agentPaths`), never by the Scope.
- **Owner's answers** (#736, #673). `node tools/ticket.mjs answers <N>` prints the comments on
  issue `<N>` whose author is `codeOwner` in `.aletha/policy.json` (login compared without case),
  oldest first, each as `--- @<login> <createdAt>` and its body, from one
  `gh issue view --json …,comments` as the agent identity; without one it prints
  `answers: no comment by @<codeOwner> on #<N>`, and without `codeOwner` it refuses. It filters
  because on a public repository anyone can comment, also under `block`'s "Answer here": a
  stranger's comment, or the App's quoting the owner, must not reach an agent as an instruction.
  An edited comment keeps its author, though anyone with write access (the App included) can edit
  it, so a comment GitHub reports as edited (`includesCreatedEdit`) gets `(edited)` on its header
  line: it may not be the owner's words.
- **Blocker states** (#421). `next` and `start` judge a ticket's `## Blocked by` from the tracker
  items they read anyway: a blocker the tracker holds counts by its item's `state`, and only one
  it does not hold is read with `gh issue view <n> --json state` (once per process). Closed and
  merged end a blocker. Under `github-labels`, whose items are the open issues, an open blocker
  needs no call and a closed one still does; `github-project` holds closed items too.
  `blockerStates` in `tools/ticket/start-decision.mjs` builds the states that `pickNext` and
  `startRefusal` judge.
- **Migration.** `node tools/ticket.mjs migrate-labels [--from <export.json>] [--apply]` reads the
  Project through `github-project` (or a saved `gh project item-list --format json` export) and
  the open issues' labels, and plans the labels: one line per issue to change
  (`#12: status Ready → status:ready; priority P0 → priority:p0; remove status:backlog`), counts of
  up-to-date, skipped (closed, `Done`, another repository) and unmappable issues with their
  reasons (an open issue that is `Done` on the board, a name outside the label model), open issues
  the board does not hold (they read as `Backlog`), then `dry run: <n> issues, nothing written`.
  `--from` alone makes no GitHub call. `--apply` writes through `github-labels`, changes only what
  differs, never closes or reopens an issue, and exits 1 while unmappable issues remain.
- **API cost**, gh calls per command (`n` open issues, `b` board items, 100 per GraphQL page):

  | Command | `github-project`                                                                  | `github-labels`                                                         |
  | ------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
  | `next`  | `main-red` list 1, items ⌈b/100⌉, fields 1, then 1 issue view per Ready candidate | `main-red` list 1, open issues ⌈n/100⌉, then the same candidate loop    |
  | `start` | items ⌈b/100⌉, fields 1, `item-edit` 1                                            | open issues ⌈n/100⌉, label list 1, POST 1, DELETE per stale label       |
  | `new`   | fields 1, `item-add` 1, `item-edit` per field, 3 s wait, item lookup 1            | issue view 1, label list 1, POST per field, DELETE per stale, re-read 1 |
  | `ship`  | fields 1, item lookup 1 (+ `item-edit`) per status check                          | issue view 1 per status check, label list 1, POST/DELETE or close       |
  | `block` | fields 1, item lookup 1 (+ `item-edit`)                                           | issue view 1, label list 1, POST 1, DELETE per stale label              |

  Neither `next` nor the WIP check makes a call per issue, and neither adapter uses
  `gh project item-list`, which the board code dropped for its cost against the rate limit.
