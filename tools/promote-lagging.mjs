// `pnpm promote --check --lagging` (#903): which sources a promote branch's bundles were built
// from, laid out as a tree to build again. A merge of `main` brings newer `packages/` sources into
// the branch and leaves its bundles behind them, as every bundle on `main` may be; what must hold
// is that the committed bytes are a build of the commit that promoted them, the newest one of the
// branch (first parent, after the merge base with origin/main) that changes a bundle, and that the
// branch's own later changes to the sources, if any, still give the same bytes
// (docs/architecture/promote.md, "A promote branch behind main"). What a merge of `main` brings
// unchanged is not the branch's; a conflict resolved by hand, a merge of another branch and an
// edit inside a merge commit are.
import { existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { run } from "./lib/sh.mjs";

/**
 * `BASE_REF` of `tools/lib/bundle.mjs`, spelled here because that module imports promote.mjs;
 * promote-lagging.test.mjs pins it.
 */
export const MAIN = "refs/remotes/origin/main";
const VENDOR = "tools/vendor";
/** What a build reads: the packages, the TypeScript base config and what resolves dependencies. */
const SOURCES = [
  "packages",
  "tsconfig.base.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
];
const STORE_MODULE = /^\/\/ node_modules\/\.pnpm\/([^/\n]+)\//gm;

function gitRun(root, args, opts = {}) {
  return run("git", ["--no-optional-locks", "--literal-pathspecs", ...args], {
    cwd: root,
    ...opts,
  });
}

function git(root, args, opts) {
  const result = gitRun(root, args, opts);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.code}): ${result.out.trim()}`);
  }
  return result.stdout;
}

const splitZ = (out) => out.split("\0").filter((entry) => entry !== "");

/** The paths of the bundles and their sources that differ between the trees `a` and `b`. */
function differing(root, a, b) {
  const paths = ["--", VENDOR, ...SOURCES];
  return splitZ(git(root, ["diff", "--name-only", "--no-renames", "-z", a, b, ...paths]));
}

/** Whether `main` holds `commit`. */
function onMain(root, commit) {
  const result = gitRun(root, ["merge-base", "--is-ancestor", commit, MAIN]);
  if (result.code > 1) throw new Error(`git merge-base failed: ${result.out.trim()}`);
  return result.code === 0;
}

/**
 * The tree git makes of merging `ours` and `theirs`, a conflicting file with its markers, so a
 * resolution by hand differs from it.
 */
function mergedTree(root, ours, theirs) {
  const args = ["merge-tree", "--write-tree", "--no-messages", ours, theirs];
  const result = gitRun(root, args);
  if (result.code > 1) throw new Error(`git merge-tree failed: ${result.out.trim()}`);
  return result.stdout.split("\n")[0].trim();
}

/** What `commit` changes by itself: against its parent, or against git's own merge of `main`. */
function ownChanges(root, commit, [first, second, ...more]) {
  const ofMain = second !== undefined && more.length === 0 && onMain(root, second);
  return differing(root, ofMain ? mergedTree(root, first, second) : first, commit);
}

/** The branch's first-parent commits after its merge base with `main`, newest first. */
function branchCommits(root) {
  const base = git(root, ["merge-base", MAIN, "HEAD"]).trim();
  const args = ["log", "--first-parent", "--format=%H %P", `${base}..HEAD`];
  return git(root, args)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split(" "));
}

/**
 * The commits whose sources must each give the branch's bundles: `{ commits }`, the one that
 * promoted them and, when the branch changed a source by itself after it, the newest such one; or
 * `{ error }` for uncommitted changes to the bundles or their sources, and for a branch that
 * changes no bundle.
 */
export function laggingSources(root) {
  const status = ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"];
  const dirty = splitZ(git(root, [...status, "--", VENDOR, ...SOURCES]));
  if (dirty.length > 0) {
    const files = dirty.map((entry) => entry.slice(3)).join(", ");
    return { error: `uncommitted changes to the bundles or their sources: ${files}` };
  }
  let later;
  for (const [sha, ...parents] of branchCommits(root)) {
    const own = ownChanges(root, sha, parents);
    if (own.some((path) => path.startsWith(`${VENDOR}/`))) {
      return { commits: later === undefined ? [sha] : [sha, later] };
    }
    if (own.length > 0) later ??= sha;
  }
  return {
    error: `no commit of this branch changes ${VENDOR}/; --lagging judges a promote branch`,
  };
}

/** Writes the files of `commit` that a build reads into `tree`. */
function checkOut(root, commit, tree, index) {
  const env = { GIT_INDEX_FILE: index };
  git(root, ["read-tree", commit], { env });
  const files = git(root, ["ls-files", "-z", "--", ...SOURCES], { env });
  git(root, ["checkout-index", "-z", "--stdin", `--prefix=${tree}${sep}`], { env, input: files });
}

/**
 * Links `into` (a `node_modules` folder of `tree`) to what `from` holds: a workspace package to
 * the one of `tree`, so no source of the checkout is read, and everything else to its real path.
 */
function linkModules(from, into, { root, tree }) {
  mkdirSync(into, { recursive: true });
  for (const name of readdirSync(from).filter((entry) => !entry.startsWith("."))) {
    if (name.startsWith("@")) {
      linkModules(join(from, name), join(into, name), { root, tree });
      continue;
    }
    const target = realpathSync(join(from, name));
    const inside = relative(join(root, "packages"), target);
    const workspace = !inside.startsWith("..") && !inside.split(sep).includes("node_modules");
    symlinkSync(workspace ? join(tree, "packages", inside) : target, join(into, name));
  }
}

/** Gives `tree` the dependencies this checkout has installed. */
function linkDependencies(root, tree) {
  symlinkSync(join(root, "node_modules"), join(tree, "node_modules"));
  for (const name of readdirSync(join(tree, "packages"))) {
    const [from, into] = [root, tree].map((at) => join(at, "packages", name, "node_modules"));
    if (existsSync(from)) linkModules(from, into, { root, tree });
  }
}

/**
 * Lays the sources of `commit` out in a new folder of `scratch`, with the dependencies the
 * checkout at `root` has installed; returns the folder.
 */
export function sourceTree(root, commit, scratch) {
  const tree = join(realpathSync(scratch), commit);
  mkdirSync(tree);
  checkOut(root, commit, tree, join(scratch, `${commit}.index`));
  linkDependencies(realpathSync(root), tree);
  return tree;
}

/** The pnpm store folders (`zod@4.6.7`) the module comments of a bundle name. Pure. */
function inlined(code) {
  return new Set([...code.matchAll(STORE_MODULE)].map((match) => match[1]));
}

/**
 * Why a build of `commit` with this checkout's dependencies can give other bytes than
 * `committed` although the sources are right: the inlined packages that moved, else that the
 * lockfile did; null when neither did.
 */
export function movedDependencies(root, commit, committed, fresh) {
  const [before, now] = [inlined(committed), inlined(fresh)];
  const gone = [...before].filter((name) => !now.has(name));
  const added = [...now].filter((name) => !before.has(name));
  if (gone.length + added.length > 0) {
    const list = (names) => (names.length === 0 ? "nothing" : names.join(", "));
    return `inlined dependencies moved: ${list(gone)} became ${list(added)}`;
  }
  const lockfile = ["diff", "--quiet", commit, "HEAD", "--", "pnpm-lock.yaml"];
  return gitRun(root, lockfile).code === 0 ? null : `pnpm-lock.yaml changed after ${commit}`;
}
