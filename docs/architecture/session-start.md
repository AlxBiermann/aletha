# The session-start record

`aletha hook start --harness claude|omp` (`packages/cli/src/hook/start.ts`, #731) records the
state of the git work tree a harness session starts on, so the stop hook can tell whether that
session changed anything (#646, PRD H-1). Today the stop hook decides from the branch alone: every
session ending in a checkout on a ticket branch gets that ticket's red gate and, in its third round,
the order to hand the ticket over, also a session that only answered a question while another
session worked the ticket in the same checkout. The stop hook's use of the record is #732; `aletha
init` wiring the start hook is #733; this repository's own hook files are #734.

- **Why not the edit hook.** The edit hook (`hook:edit`) sees the session's edit-tool calls and
  could note the session id on each. A change written through the shell (`sed`, a generator,
  `git apply`, `git commit`) passes no edit hook, so attribution by edit calls would let a session
  that changed files that way stop without a gate. The record instead compares states: whatever
  tool made a change, git sees it.
- **The record.** `.aletha/.cache/sessions/<sha256 of the session id>.json` under the work
  tree's top level, `{ "session": "<id>", "fingerprint": "<64 lowercase hex>" }` on one line
  (`sessionStartPath` and `parseSessionStart` in `packages/core/src/session-start.ts`). The file
  name is the hash, so any id gives one safe name. `parseSessionStart(text, session)` reads as no
  record content that is not JSON, lacks a field, has an empty session id or a fingerprint that is
  not 64 lowercase hex characters, and a record whose `session` is another id, so the start hook
  and the stop hook read a record the same way. `.aletha/.cache/` is git-ignored, so every
  worktree has its own records ([worktrees](worktrees.md)). The hook refuses to write when
  `.aletha`, `.aletha/.cache` or `sessions` is a symlink, and creates its temp file exclusively,
  so a planted link cannot send the write outside the work tree.
- **First record wins.** A later start with the same id keeps the record: Claude Code sends
  `SessionStart` again on `resume`, `compact` and `clear` (`source`), possibly with the same id, and
  omp's extension calls the hook on `session_start` and `session_switch`. If a restart could
  replace the record, a session could launder its own edits by restarting before it stops. The
  record is written as a temp file hard-linked to its name, which fails when a record exists, so of
  two starts at once the first keeps it; an invalid record is replaced. Nothing removes records:
  they are a few bytes each, in a git-ignored cache.
- **The fingerprint** (`workTreeFingerprint` in `packages/cli/src/hook/fingerprint.ts`, which
  the stop hook reuses) is sha256 over, each part followed by a NUL: the checked-out branch
  (`git symbolic-ref HEAD`, `detached` without one); HEAD's oid (`unborn` before the first
  commit); and for every entry of `git status --porcelain=v2 -z --untracked-files=all`, its
  records as bytes and, for every path it names (a rename's original path too), what the work tree
  holds there: `absent`, a symlink's target (hashed, never followed), a regular file's executable
  bit and content hash, or `other` for a directory. So a second edit of an already modified file,
  a new untracked file, a staged change, a commit and a checkout each change it. Paths are raw
  bytes from `-z`, so a name with a space or a newline is one path. git runs with
  `--no-optional-locks`, so taking a fingerprint never rewrites the index under another git
  command, and without the variables that would point it at another repository, index or work
  tree or change how it reads pathspecs (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`,
  `GIT_*_PATHSPECS` and kin), which a calling harness or git hook may have set.
- **What it leaves out.** Git-ignored files do not count: status does not list them, and
  `node_modules`, build output and logs change on their own. A session that only writes ignored
  files counts as having changed nothing; such files do not reach a commit unless forced. Aletha's
  own `.aletha/.cache/` is left out, ignored or not, since the hooks write there while the session
  runs (these records, the stop hook's state, `blocked-<N>`): its paths are dropped from the
  status before hashing, not by a pathspec, which `GIT_LITERAL_PATHSPECS` would turn into a
  literal path. A rename into or out of the cache keeps its status record and its other path, so
  `git mv a.txt .aletha/.cache/` still counts as the deletion of `a.txt`.
  What changes inside an untracked nested repository (`? nested/`) or a submodule is left out
  too: status lists the directory, which hashes as the constant `other`, and git does not look
  inside a nested repository; of a submodule only its status line counts (a new commit, or its
  first dirty file turning it `S.M.`), not a further edit. The stop hook's token usage file
  under `.aletha/evidence/<N>/` is in the tree, so #732 compares before it records usage.
- **Cost.** Only what status lists is read: git walks the untracked directories once (it does
  anyway for `git status`), and each listed file is read whole, in 64 KiB chunks. The cost grows
  with the bytes of the listed files, at every start and, after #732, at every stop: 2000 small
  untracked files took 0.2 to 0.3 s on a laptop (Apple silicon, 2026-12-08), and the review
  measured 3.5 s for one untracked 1 GiB file. A clean tree costs three git calls and no file
  read. Keep large generated files ignored.
- **Output.** The hook always exits 0 with empty stdout: Claude Code adds a `SessionStart` hook's
  stdout to the session's context. No session id, no git work tree, a git failure, a listed file
  that cannot be read, a symlink on the record's folder or a write failure record nothing and say
  why in one stderr line, `hook start: <cause>; nothing recorded`; a file system error is named by
  its code, never by an absolute path. A session without a record is judged as today.
- **Still open.** Two sessions editing one checkout at once still share one verdict: the
  fingerprint cannot tell whose change it is. That stays with `wip.maxInProgress` and worktrees
  ([parallel work](parallel-work.md)). A harness without a start event keeps today's behaviour.
- **Trust.** The record has the trust of the `blocked-<N>` marker: an agent can write either, and
  so could write a record matching the tree it leaves. Like the marker, it only lets a session
  stop; pre-push and CI still gate the merge.
