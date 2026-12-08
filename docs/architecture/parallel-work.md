# Parallel work

- **Parallel work.** `wip.maxInProgress` in `.aletha/policy.json` decides how many tickets may
  be In progress at once: 5 (owner decision of 2026-11-22, #195), so a sixth `start` refuses.
  A ticket worked next to others is started with `start <N> --worktree`, and each session's
  working directory is its ticket's worktree; nothing forces that.
  - **Overlapping Scope (#160).** A ticket is in flight while its issue is open and its Status
    is `In progress` or `In review`: its PR changes its files until it merges, and an In-review
    PR waiting for the owner holds them for hours. `Ready`, `Backlog` (also a ticket parked with
    `block`) and closed tickets occupy nothing. `next` skips a Ready ticket with closed blockers
    whose `## Scope` overlaps a ticket in flight, one line each:
    ``skip #<c> <title>: Scope overlaps #<f> (<status>, <PR URL or "no PR">) on `<a>` ∩ `<b>`[, …][; #<f2> …]``,
    and when it skipped some and none is left it refuses with
    `every Ready ticket with closed blockers overlaps work in flight (skipped: #<c>, …)`; a
    trusted `main-red` issue still comes first, overlap or not. `start` on a Ready ticket that
    is no trusted `main-red` (never on a resume) refuses an overlap before it fetches, branches,
    writes a status or comments: `#<n>'s Scope overlaps work in flight:` and one line per ticket
    in flight, `  #<f> (<status>, <PR URL or "no PR">) on …`; the next step names waiting for
    those merges, `next`, and `start <n> --allow-overlap "<reason>"`. That flag is the only
    override (no environment variable): `start` posts and prints the issue comment
    ``Started with overlapping Scope: #<f> `<a>` ∩ `<b>`[; …]`` / `Reason: <reason>`, and `ship`
    turns the newest such comment by the code owner or by the login that runs `start` (the
    App's bot, or the ambient login under the shared identity) into an owner to-do (whichever
    PR merges second may need another `ship`). `ship` reads the comments through REST
    (`issueComments`, `repos/<repo>/issues/<n>/comments`), which names the App's bot
    `<slug>[bot]` with `user.type` `Bot`; `overlapTodo` (`tools/ticket/summary.mjs`) matches each
    trusted login exactly, case aside, and a `[bot]` login only with that flag. A user login
    cannot hold `[` or `]`, so a user who registers the App's plain slug (the name
    `gh issue view --json comments` shows for the bot) is a stranger. `start --worktree` checks
    in the main checkout and hands the flag on to the worktree's own `start`, which comments once.
  - **The overlap rule.** `globsOverlap` in `tools/ticket/scope.mjs`: two globs overlap when
    some path matches both. For the policy's glob subset this is decided by a search over pairs
    of positions in the two patterns, memoised: first over segments (a `**` segment matches zero
    or more segments), then over the characters of two segments (`*` matches zero or more, `?`
    exactly one character other than `/`), with case ignored the way `tools/lib/glob.mjs`'s `i`
    flag ignores it. It is exact except for one corner where it errs towards overlap: a trailing
    `**` also matches zero segments, so `a/**` overlaps `a`. `scopeOverlap` reports
    every overlapping pair of entries except two `shared:` ones: two tickets may append to one
    seam at once, at the price of a merge conflict or a stale review on the second PR, which
    `ship` reports (`merging origin/main failed`, a red `gate:review`). A missing or unparseable
    Scope (on 2026-11-22: prose in 35 of 76 open tickets, 4 of them Ready and 1 In progress;
    none in 20 Backlog tickets) counts as `**`, with a line
    `warning: #<n> has no machine-readable Scope (…); treated as overlapping everything. Rewrite it: gh issue edit <n> -R <repo> --body-file <file>`:
    such a ticket starts only while nothing is in flight, and while in flight it holds every
    other start back. The case table is `tools/ticket/scope.test.mjs`.
  - **Cost.** `next`: one `gh issue list --state open --json number,title,state,body` (the
    bodies of the Ready candidates and of the tickets in flight) instead of one `gh issue view`
    per candidate, and one `gh pr list` only when it skips a candidate. `start` on a Ready
    ticket: one `gh issue list` when another ticket is in flight (none otherwise) and one
    `gh pr list` only when it refuses; `--worktree` checks in both checkouts. `ship` adds
    `comments` to the issue view it makes anyway, plus one `gh api user` under the shared
    identity when an override comment exists. The issue list refuses at 1000 open issues,
    as the label tracker does.
  - **How the orchestrator picks parallel tickets.** Run `next`, start what it names with
    `start <N> --worktree`, and repeat until `next` refuses or the WIP limit does. A skipped
    ticket waits for the named one to merge; `--allow-overlap` only when the owner wants both
    now. A Ready ticket whose Scope is still prose waits for an empty board: rewrite it as
    bullets to run it beside others. With PRs awaiting the owner, run
    `node tools/ticket.mjs keep-current` once he has approved and armed them.
  - **Gates side by side (#200).** Each session runs the gate on its own: every stop (the
    `static` rows only since #561), the pre-push hook, and up to three test-suite runs per `ship`
    (proof re-run, a whole-gate proof, the pre-push gate; #206 cuts that down). Until #670 the
    gate's `test` check answered that with a cap: vitest alone starts cores − 1 workers per run,
    so outside CI it passed `--maxWorkers` with half the cores, at least 2 (5 on the 10-core
    machine). Since #670 the suites of several gates no longer run side by side: outside CI the
    `test` row holds a machine-wide lock while vitest runs, the directory
    `<os.tmpdir()>/aletha-test-lock` (`tools/gate/checks/test-lock.mjs`; `mkdir` makes it in one
    step, its file `pid` names the holder, the row removes it when vitest ends). A row that finds
    it says so once on stderr (`test: waiting for the suite of another gate on this machine`, with
    the lock's path and the holder's pid), waits, polling every 250 ms, and takes it over when the
    holder's process is gone, or when the directory has had no `pid` for 5 s (a holder that died
    between the two writes); there is no wait limit, the gate's budget ends a waiting row. Two
    waiters that judge the same dead lock at the same moment may both take it and run side by
    side: that costs time, not a verdict. `os.tmpdir()` is per user on macOS, so two users or two
    containers do not queue on each other; under a `/tmp` shared between users a waiter cannot
    remove another user's dead lock, and its row fails with that error. The one suite that runs
    gets 70 % of
    the cores as workers, at least 2 (`tools/gate/checks/test-workers.mjs`; 7 on the 10-core
    machine), not vitest's own cores − 1: measured for #670 on 4 performance and 6 efficiency
    cores, the whole gate took 66.5 to 87.6 s with 7 workers (six runs, median 73 s; the static
    rows beside the suite 46 to 64 s) and 71.5 to 92.8 s with 9 (nine runs, median 84 s; the
    static rows 74 to 87 s instead of 24 s alone, so they and not the suite ended the gate),
    82.5 to 94.8 s with 10 and 12, 100.1 s with 5; and a timing test failed in 3 of 21 full runs
    with 9 or more workers (`process/group.test.ts`, and a 60 s timeout each in
    `verify-skill/run.test.ts` and `gate/run.test.ts`), in none of 14 runs with 7 or fewer
    ([`gate-exec` time](gate-exec-time.md) has the runs). CI is recognised by
    `GITHUB_ACTIONS=true`, as `tools/lib/git.mjs` does (`CI=true` is set in agent shells too);
    there the row takes no lock and vitest keeps its default. `ALETHA_TEST_WORKERS=<n>`, a
    positive whole number, overrides the count in and outside CI; any other value turns `test`
    red before vitest starts.
    `vitest.config.ts` gives every test and hook 60 s (vitest's defaults: 5 s and 10 s), since
    many of them spawn `git` and `node`. The cap's measurement, once on 2026-11-22 on the
    10-core machine beside other agents (load average 10 to 75), each suite's time and the
    slowest test, uncapped → capped at half: alone 54–57 s → 75–82 s (about 40 % slower); two
    suites at once 95 s → 107 s, slowest test 18 s → 10 s; three 128 s → 153–155 s,
    23 s → 15 s; four 197–199 s → 180–182 s, 36 s → 17 s. The other agents' load rose between
    the uncapped and the capped runs of two and three suites, which weighs against the cap
    there. So the cap traded suite time for headroom against timeouts and was faster only from
    four suites on; one fixed 5 s wait in `packages/cli/src/gate/run.test.ts` still failed
    under that load (#210).
    The stop hook's gate has a budget of 150 s (`budgetSeconds` in `.aletha/gate.json`); three
    capped suites at once took 153–155 s (128 s uncapped, at lower load), so a stop while two
    other gates run reports `test` as timed out and every check after it as not run (#209).
    Measured on 2026-11-23 on a ticket-branch copy, the whole hook, two runs each: Stage 0's
    77 s and 100 s, the product's 87 s and 113 s (load average 2 to 11); while the load average
    rose to 65 both used the 150 s, Stage 0's with no check result in its report, the product's
    with `format`, `lint` and `typecheck` green and the rest timed out or not run. Measured again
    in the week of 2026-11-24 on the 10-core machine: `test` alone about 90 s idle, 160–350 s
    with three to five agents working (load average 9 to 40), once 583 s; a stop's timeout blocked
    like a red verdict and cost one of the loop guard's three rounds (an identical timeout report
    also counts as no progress). Since #209, promoted with #571, the product's hook lets a stop
    through when the budget cut off the run before any check that finished was red, without
    counting a round, and runs only the checks `stop.skip` in the gate config does not name
    ([Self-hosting](self-hosting.md)). Since #561 `.aletha/gate.json` sets `"skip": ["test"]`:
    this repo's stop gate runs the 17 `static` rows and leaves `test` to the pre-push gate and
    `gate-exec`.
  - **Not yet controlled.** The Scope is the ticket's promise; nothing checks a PR against it
    (#196). A PR that falls behind `main` while `ship` waits is caught up by `ship` unless `main`
    changed one of its files ([Catch-up](merge-queue.md)), and sessions on one
    machine are not isolated from each other (#132).
