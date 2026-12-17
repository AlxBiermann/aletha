// Linked git worktrees for ticket work (#163): read `git worktree list --porcelain -z`, find the
// worktree that holds a ticket's branch, derive where a ticket's worktree lives, and decide what
// `start`, `start --worktree` and `ship` do there. Pure: git and the file system reach these
// functions only as arguments (`ops`, `git`), so tests drive them with real git in temp repos.
import { basename, dirname, join } from "node:path";
import { roundsPath, usagePath } from "../lib/evidence-bundle.mjs";
import { issueFromBranch } from "../lib/git.mjs";

const BRANCH_REF = "refs/heads/";

/** `value` quoted for a POSIX shell when it holds anything but safe path characters. */
export function shellQuote(value) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

function newEntry(path, main) {
  return {
    path,
    head: null,
    branch: null,
    detached: false,
    bare: false,
    locked: null,
    prunable: null,
    main,
  };
}

/** Applies one porcelain attribute line (`<key>[ <value>]`) to `entry`. */
function applyField(entry, key, value) {
  if (key === "HEAD") entry.head = value;
  else if (key === "branch") {
    entry.branch = value.startsWith(BRANCH_REF) ? value.slice(BRANCH_REF.length) : value;
  } else if (key === "detached") entry.detached = true;
  else if (key === "bare") entry.bare = true;
  else if (key === "locked") entry.locked = value;
  else if (key === "prunable") entry.prunable = value;
}

/**
 * `git worktree list --porcelain -z` as `[{ path, head, branch, detached, bare, locked, prunable,
 * main }]`: `branch` without `refs/heads/` (null when detached or bare), `locked` and `prunable`
 * the reason (`""` without one) or null, `main` true for the first entry, the main worktree.
 */
export function parseWorktrees(porcelain) {
  const list = [];
  let entry = null;
  for (const field of porcelain.split("\0")) {
    if (field === "") {
      entry = null;
      continue;
    }
    const space = field.indexOf(" ");
    const key = space === -1 ? field : field.slice(0, space);
    const value = space === -1 ? "" : field.slice(space + 1);
    if (key === "worktree") {
      entry = newEntry(value, list.length === 0);
      list.push(entry);
    } else if (entry !== null) {
      applyField(entry, key, value);
    }
  }
  return list;
}

/** The worktree in `list` whose branch is ticket `n`'s (`<prefix><n>-…`), or null. */
export function worktreeFor(list, prefix, n) {
  return (
    list.find((entry) => entry.branch !== null && issueFromBranch(entry.branch, prefix) === n) ??
    null
  );
}

/**
 * Where `block <n>` writes its marker: the worktree that holds ticket `n`'s branch (whose stop
 * hook reads it), unless its directory is gone; else `root`, the checkout `block` runs in.
 */
export function markerRoot(list, prefix, n, root) {
  const holder = worktreeFor(list, prefix, n);
  return holder !== null && holder.prunable === null ? holder.path : root;
}

/** The git call whose output `linkedWorktree` reads: the git dir and the common dir, absolute. */
export const GIT_DIRS = ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"];

/** Whether `git <GIT_DIRS>` output comes from a linked worktree: its git dir is not the common one. */
export function linkedWorktree(revParse) {
  const [gitDir, commonDir] = revParse.trim().split("\n");
  return gitDir !== commonDir;
}

/**
 * Where ticket `n`'s worktree lives: `<parent>/<name>-worktrees/<n>` beside the main checkout
 * `mainCheckout` (`~/Develop/aletha` → `~/Develop/aletha-worktrees/163`).
 */
export function worktreeDir(mainCheckout, n) {
  return join(dirname(mainCheckout), `${basename(mainCheckout)}-worktrees`, String(n));
}

/** The refusal for ticket `n` whose branch `holder` (a `parseWorktrees` entry) holds. */
function holderRefusal(holder, n) {
  const path = shellQuote(holder.path);
  if (holder.prunable !== null) {
    return {
      cause: `#${n}'s branch ${holder.branch} is still checked out in the deleted worktree ${holder.path}`,
      next: "drop the stale entry with git worktree prune, then start again",
    };
  }
  const away = holder.main
    ? `switch it to main: git -C ${path} switch main`
    : `remove it: git worktree remove ${path}`;
  return {
    cause: `#${n} has a worktree at ${holder.path}`,
    next: `continue there (cd ${path}), or ${away}`,
  };
}

/**
 * Plain `start`'s first check: `{ cause, next }` when ticket `n`'s branch is checked out in a
 * worktree other than `current` (the toplevel `start` runs in), else null.
 */
export function startHolderRefusal({ list, prefix, n, current }) {
  const holder = worktreeFor(list, prefix, n);
  if (holder === null || (holder.path === current && holder.prunable === null)) return null;
  return holderRefusal(holder, n);
}

/** The refusal for `dir`, which `start --worktree` would use but something else holds. */
function dirRefusal(dir, there, n) {
  const path = shellQuote(dir);
  if (there === undefined) {
    return {
      cause: `${dir} exists and is not a worktree of this repository`,
      next: `move or remove it (it is where #${n}'s worktree goes), then start again`,
    };
  }
  if (there.prunable !== null) {
    return {
      cause: `${dir} is registered as a worktree whose directory is gone`,
      next: "drop the stale entry with git worktree prune, then start again",
    };
  }
  return {
    cause: `${dir} is a worktree on ${there.branch ?? "a bare repository"}, not on #${n}'s branch`,
    next: `finish that work and remove it (git worktree remove ${path}), then start again`,
  };
}

/**
 * What `start <n> --worktree` does with ticket `n`'s worktree `dir` (`worktreeDir`), given the
 * worktrees `list` and whether `dir` exists: `{ dir, create: true }` (add it), `{ dir, create:
 * false }` (resume: it holds #n's branch, or is detached), or `{ refusal: { cause, next } }`: #n's
 * branch is held by another worktree (the current one included), or `dir` belongs to something
 * else.
 */
export function worktreePlan({ list, prefix, n, dir, dirExists }) {
  const holder = worktreeFor(list, prefix, n);
  if (holder !== null) {
    const ours = holder.path === dir && holder.prunable === null;
    return ours ? { dir, create: false } : { refusal: holderRefusal(holder, n) };
  }
  const there = list.find((entry) => entry.path === dir);
  if (there === undefined && !dirExists) return { dir, create: true };
  if (there !== undefined && there.detached && there.prunable === null) {
    return { dir, create: false };
  }
  return { refusal: dirRefusal(dir, there, n) };
}

/**
 * `start --worktree`'s sequence for `plan` (`worktreePlan` without a refusal). `ops`: `add(dir)`,
 * `install(dir)`, `start(dir)` (each throws on failure), and `remove(dir)` → `{ code, out }`.
 * A failed install or start removes a worktree this run added (never one it resumed) and rethrows,
 * the removal's result appended to the error's message.
 */
export function startWorktree({ dir, create }, ops) {
  if (create) ops.add(dir);
  try {
    ops.install(dir);
    ops.start(dir);
  } catch (error) {
    if (create) {
      const removed = ops.remove(dir);
      error.message +=
        removed.code === 0
          ? `\nworktree removed again: ${dir}`
          : `\nalso: could not remove ${dir}: ${oneLine(removed.out)}`;
    }
    throw error;
  }
}

/**
 * The session line `start --worktree` prints for `dir`: through the launcher under the App
 * identity (`kind` "app"), else the harness itself.
 */
export function sessionLine(dir, kind) {
  const harness =
    kind === "app" ? "node tools/identity/agent-session.mjs -- <omp|claude>" : "<omp|claude>";
  return `next: cd ${shellQuote(dir)} && ${harness}`;
}

/**
 * Which of `ship`'s closing steps run, for a `linked` worktree or the main checkout, after a
 * merge (`merged`) or on the human path. The main checkout behaves as before #163: back on
 * `main`, pulled and the branch deleted after a merge. A linked worktree never checks out `main`
 * (the main checkout has it): after a merge it removes itself and then its branch, as the last
 * step; on the human path it stays for another `ship`.
 */
export function finishPlan({ linked, merged }) {
  return {
    checkoutMain: !linked,
    pullMain: !linked && merged,
    deleteBranch: !linked && merged,
    removeWorktree: linked && merged,
    keepWorktree: linked && !merged,
  };
}

function oneLine(text) {
  return text.trim().split("\n").join(" ");
}

/** The only two files a stop can append to after the ticket's evidence commit. */
const telemetryPaths = (n) => [usagePath(n), roundsPath(n)];

/** The by-hand equivalent of `discardTelemetryTails`. A failed restore must stop removal. */
function discardCommand(dir, n) {
  const files = telemetryPaths(n).map(shellQuote).join(" ");
  return (
    `(cd ${shellQuote(dir)} && for file in ${files}; do ` +
    'children=$(git ls-files -- "$file/*") && [ -z "$children" ] && [ ! -d "$file" ] || exit 1; ' +
    'if git cat-file -e "HEAD:$file" 2>/dev/null; ' +
    'then git checkout -q HEAD -- "$file"; ' +
    'else git rm -q -f --cached --ignore-unmatch -- "$file" && git clean -q -f -- "$file"; ' +
    "fi || exit 1; done)"
  );
}

/**
 * The commands that remove worktree `dir` of ticket `n` and its `branch` through the main checkout
 * `main`, after discarding the two uncommitted tails a stop on the branch leaves.
 */
function removalCommand({ main, dir, branch, n }) {
  const at = `git -C ${shellQuote(main)}`;
  const remove = `${at} worktree remove ${shellQuote(dir)} && ${at} branch -D ${shellQuote(branch)}`;
  return `${discardCommand(dir, n)} && ${remove}`;
}

/** What `ship`'s human path prints in a linked worktree `dir` of ticket `n`. */
export function keptLines({ main, dir, branch, n }) {
  return [
    `worktree kept: ${dir}`,
    `  after the merge, run node tools/ticket.mjs ship there again: it marks #${n} Done and removes the worktree and ${branch}`,
    `  or by hand: ${removalCommand({ main, dir, branch, n })}`,
  ];
}

/**
 * A tracked file is restored from `HEAD`, an untracked or newly added one deleted. Never clean
 * a directory: git pathspecs match its contents too. Returns the line `ship` prints, or null
 * when there was no tail.
 */
function discardTail(path, git) {
  // Both columns matter: the index can hold a tail even if the working file matches HEAD.
  // A deletion, a type change or any child of this path is not a telemetry append.
  const status = git(["status", "--porcelain", "-z", "--no-renames", "-uall", "--", path]);
  if (status.code !== 0) return `ship: could not inspect ${path}: ${oneLine(status.out)}`;
  if (status.stdout.slice(3) !== `${path}\0` || !/^[ AM?][ M?] /.test(status.stdout)) return null;
  const steps =
    git(["cat-file", "-e", `HEAD:${path}`]).code === 0
      ? [["checkout", "HEAD", "--", path]]
      : [
          ["rm", "-q", "-f", "--cached", "--ignore-unmatch", "--", path],
          ["clean", "-q", "-f", "--", path],
        ];
  for (const args of steps) {
    const result = git(args);
    if (result.code !== 0) {
      return `ship: could not discard the uncommitted changes to ${path}: ${oneLine(result.out)}`;
    }
  }
  return `ship: discarded the uncommitted changes to ${path}: they cannot reach the merged bundle`;
}

/**
 * After the merge, discard only the ticket's usage and rounds since the evidence commit:
 * they would block checkout or worktree removal. Report each independently, including failures.
 */
export function discardTelemetryTails(n, git) {
  return telemetryPaths(n)
    .map((path) => discardTail(path, git))
    .filter((line) => line !== null);
}

/**
 * Removes worktree `dir` of ticket `n` and then its `branch` through the main checkout `main`,
 * never with `--force`: git refuses a worktree with changes, untracked files or a lock, which is
 * then kept and named. `git(args, cwd)` → `{ code, out }`. Returns the lines `ship` prints.
 */
export function removeTicketWorktree({ main, dir, branch, n }, git) {
  const removed = git(["worktree", "remove", dir], main);
  if (removed.code !== 0) {
    return [
      `worktree kept: ${dir}: ${oneLine(removed.out)}`,
      `  check it, then remove it: ${removalCommand({ main, dir, branch, n })}`,
    ];
  }
  const deleted = git(["branch", "-D", branch], main);
  const removedLine =
    deleted.code === 0
      ? `worktree removed: ${dir} (branch ${branch} deleted)`
      : `worktree removed: ${dir}; branch ${branch} kept: ${oneLine(deleted.out)}`;
  return [
    removedLine,
    `  the session that worked here has lost its directory, and with it its stop hook and command guard: end it; new work starts in a new session from the main checkout ${main}`,
  ];
}
