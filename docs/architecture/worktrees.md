# Worktrees

- **Worktrees (#163).** A ticket can live in a linked git worktree of its own, so two sessions
  work two tickets on one machine without sharing a working tree, and the main checkout (the
  owner's) stays on `main` and clean. `node tools/ticket.mjs start <N> --worktree`, run in any
  checkout (normally the main one), uses `<parent>/<name>-worktrees/<N>` beside the main checkout
  (`~/Develop/aletha` → `~/Develop/aletha-worktrees/163`). It refuses, before the identity
  mints and before any network call, when #N's branch is checked out in another worktree (also
  the current checkout) or that directory belongs to something else (a plain directory, a
  worktree on another branch, a registered worktree whose directory is gone), naming it; a
  worktree there on #N's branch or detached is resumed. Then it runs `start`'s refusals but
  "working tree clean", fetches, adds the worktree detached at `origin/main`, runs
  `pnpm install --frozen-lockfile --prefer-offline` in it and the worktree's own
  `node tools/ticket.mjs start <N>` there (which checks out the branch as plain `start` does:
  local, remote, or new from `origin/main`), and prints `worktree: <dir>` and the session line,
  `next: cd <dir> && node tools/identity/agent-session.mjs -- <omp|claude>` (under `shared`, the
  harness alone). If the install or that `start` fails, a worktree it added is removed again
  (`git worktree remove`, never `--force`). Plain `start <N>` refuses too when #N's branch is
  checked out in another worktree, so the single-checkout flow keeps working beside it.
  - **Shared and not shared.** Repository config is shared: `core.hooksPath` is the relative
    `.githooks`, which git resolves in the root of the worktree a hook runs in, so each worktree
    runs its own `pre-push`. Per worktree: `node_modules` (without it every gate check that needs
    a tool is red with `<root>/node_modules/.bin/<tool> not found; run pnpm install in <root>`),
    `.aletha/.cache/` (the stop hook's `stop-state.json` and `blocked-<N>`; `block <N>` writes its
    marker into the worktree that holds #N's branch; the session-start records under `sessions/`,
    [session start](session-start.md)), and other ignored files. Every tool takes
    `ROOT` from its own file, so evidence, `with-copy.mjs`, the stop hook and the launcher act on
    the worktree they run from.
  - **`ship` in a linked worktree** never runs `git checkout main` (the main checkout has it).
    After `merged:` it removes its own worktree and then the local branch through the main
    checkout (`git -C <main> worktree remove <dir>`, `git -C <main> branch -D <branch>`), as its
    last step; git refuses a dirty or locked worktree, which stays with a line naming it and the
    commands that remove it. The session that ran `ship` there has lost its directory, and with it
    its stop hook and (in Claude Code, which runs it from `$CLAUDE_PROJECT_DIR`) its command
    guard: it ends there, and new work starts in a new session. On the human path the worktree
    stays on the ticket branch (the ticket may need another `ship`), so each stop of a session
    there runs the gate; after the merge, `ship` there again finds the merged PR, marks the
    ticket Done and removes the worktree. No path needs `git worktree prune`. Nothing updates the
    main checkout's local `main`: `start` branches from the fetched `origin/main`, and the owner
    pulls when he wants. In the main checkout `ship` behaves as before.
