import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { devNull } from "node:os";
import { DEFAULT_BASE } from "@aletha/core";

// The evidence audit's reads (#1109): git objects of one resolved commit, never the work tree, the
// index or a ref read again. Each tree is listed by its object id, so no path is interpreted; each
// blob is sized by its tree entry before it is read. Git runs without any inherited variable but
// the ones that find it, without system or global config (`GIT_CONFIG_*` of the caller included),
// without replace refs, without any transport (so a partial clone's missing object is missing,
// never fetched, on every git version) and without discovering a bare repository by itself.

/** The environment names git keeps: where to find it, and where it may put temporary files. */
const KEPT = ["PATH", "SYSTEMROOT", "TMPDIR", "TEMP", "TMP"] as const;

/** An object id of a SHA-1 or SHA-256 repository. */
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The bytes a ref, path or tree listing may take on stdout. */
const TEXT_CAP = 65_536;
/** The bytes one tree listing may take. */
const TREE_CAP = 4_194_304;

/** The mode of a tree entry that is a folder, and those of a regular file. */
export const TREE_MODE = "040000";
const FILE_MODES: readonly string[] = ["100644", "100755"];

/** Where git runs and with what environment. */
export interface AuditGit {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** Listings by tree id: an object id names its content, so a listing never changes. */
  readonly trees: Map<string, TreeEntry[] | null>;
}

/** One entry of a tree: `size` is null for anything but a blob. */
export interface TreeEntry {
  readonly mode: string;
  readonly oid: string;
  readonly size: number | null;
  readonly name: string;
}

/** What `resolveHead` pins: the top folder, the commit and branch of `HEAD`, the base commit. */
export interface Head {
  readonly git: AuditGit;
  readonly commit: string;
  readonly branch: string | null;
  readonly base: string | null;
}

function auditGit(cwd: string, env: NodeJS.ProcessEnv): AuditGit {
  const kept: Record<string, string> = {};
  for (const name of KEPT) {
    const value = env[name];
    if (value !== undefined) kept[name] = value;
  }
  return {
    cwd,
    trees: new Map(),
    env: {
      ...kept,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: devNull,
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_NO_LAZY_FETCH: "1",
      GIT_ALLOW_PROTOCOL: "",
      GIT_TERMINAL_PROMPT: "0",
      GIT_OPTIONAL_LOCKS: "0",
      LC_ALL: "C",
    },
  };
}

/** Stdout of git with `args`, or null when it cannot run, fails or writes more than `cap`. */
function run(git: AuditGit, args: readonly string[], cap: number, input?: string): Buffer | null {
  // Command-line config: a repository's own config cannot turn the bare-repository check off.
  const options = ["--no-replace-objects", "-c", "safe.bareRepository=explicit"];
  const result = spawnSync("git", [...options, ...args], {
    cwd: git.cwd,
    env: git.env,
    input,
    maxBuffer: cap,
    stdio: ["pipe", "pipe", "ignore"],
  });
  return result.error === undefined && result.status === 0 ? result.stdout : null;
}

function text(git: AuditGit, args: readonly string[]): string | null {
  return run(git, args, TEXT_CAP)?.toString("utf8").trim() ?? null;
}

/** The commit `rev` (`HEAD` or an object id) names, or null when it names none. */
function commitOf(git: AuditGit, rev: string | null): string | null {
  if (rev === null) return null;
  const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`];
  const oid = text(git, args);
  return oid !== null && OID.test(oid) ? oid : null;
}

/** The object the full ref `ref` itself names, or null: never a tag or branch of that name. */
function exactRef(git: AuditGit, ref: string): string | null {
  const oid = text(git, ["show-ref", "--verify", "--hash", ref]);
  return oid !== null && OID.test(oid) ? oid : null;
}

/** Whether `path` is `folder` or lies inside it. */
const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/**
 * The top folder of the work tree that holds `cwd`, or null outside one. A repository whose git
 * folder and work tree nest other than as `<top>/.git`, or one found from a `cwd` outside the
 * work tree it reports, is a bare layout the branch can commit (with `core.worktree`): null too,
 * also on git before 2.38, which ignores `safe.bareRepository`.
 */
function workTreeTop(cwd: string, env: NodeJS.ProcessEnv): string | null {
  const found = text(auditGit(cwd, env), ["rev-parse", "--show-toplevel", "--absolute-git-dir"]);
  const [top = "", gitDir = ""] = found?.split("\n") ?? [];
  return top === "" || gitDir === "" || bareLayout(top, gitDir, cwd) ? null : top;
}

/** Whether git found `top` and `gitDir` from `cwd` in a layout a branch can commit. */
function bareLayout(top: string, gitDir: string, cwd: string): boolean {
  if (within(gitDir, top)) return gitDir !== `${top}/.git`;
  return within(top, gitDir) || !within(realpathSync.native(cwd), top);
}

/**
 * The repository that holds `cwd` (`workTreeTop`), `HEAD` resolved once: its branch (null when
 * detached) and that branch ref's commit, and the commit the ref `DEFAULT_BASE` itself names
 * (null without one); null outside a work tree or without a commit. Every later read takes
 * these ids.
 */
export function resolveHead(cwd: string, env: NodeJS.ProcessEnv): Head | null {
  const top = workTreeTop(cwd, env);
  if (top === null) return null;
  const git = auditGit(top, env);
  const ref = text(git, ["symbolic-ref", "--quiet", "HEAD"]);
  const commit = commitOf(git, ref === null ? "HEAD" : exactRef(git, ref));
  if (commit === null) return null;
  const branch = ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
  return { git, commit, branch, base: commitOf(git, exactRef(git, DEFAULT_BASE)) };
}

const NAMES = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A listing's bytes as text, or null when they are not valid UTF-8: no two names may alias. */
function listingText(bytes: Buffer): string | null {
  try {
    return NAMES.decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

const ENTRY = /^(\d{6}) [a-z]+ ([0-9a-f]+) +(-|\d+)\t([^]+)$/;

/** One `ls-tree -z -l` record as an entry, or null when it does not parse. */
function treeEntry(record: string): TreeEntry | null {
  const match = ENTRY.exec(record);
  if (match === null) return null;
  const [, mode = "", oid = "", size = "-", name = ""] = match;
  return { mode, oid, size: size === "-" ? null : Number(size), name };
}

/** The entries of the tree (or commit's root tree) `oid`, or null when it cannot be listed. */
function listTree(git: AuditGit, oid: string): TreeEntry[] | null {
  if (!OID.test(oid)) return null;
  const cached = git.trees.get(oid);
  if (cached !== undefined) return cached;
  const out = run(git, ["ls-tree", "-z", "-l", oid], TREE_CAP);
  const entries = (out === null ? null : listingText(out))
    ?.split("\0")
    .filter((record) => record !== "")
    .map(treeEntry);
  const listed = entries?.every((entry) => entry !== null) ? entries : null;
  git.trees.set(oid, listed);
  return listed;
}

/** Whether `entry` is a regular file (no symlink, no gitlink). */
export function isFileEntry(entry: TreeEntry): boolean {
  return FILE_MODES.includes(entry.mode);
}

/**
 * The listing of the folder `parts` under the root tree of `commit`, each part on the way a tree:
 * `"absent"` when a part is missing, `"unsafe"` when one is no tree (a symlink, a file, a
 * submodule) or a listing fails.
 */
export function folderAt(
  git: AuditGit,
  commit: string,
  parts: readonly string[],
): TreeEntry[] | "absent" | "unsafe" {
  let entries = listTree(git, commit);
  for (const part of parts) {
    if (entries === null) return "unsafe";
    const entry = entries.find((e) => e.name === part);
    if (entry === undefined) return "absent";
    if (entry.mode !== TREE_MODE) return "unsafe";
    entries = listTree(git, entry.oid);
  }
  return entries ?? "unsafe";
}

/**
 * The bytes of the regular-file `entries`, in their order, read by one `git cat-file --batch`
 * after their sizes were checked by the caller; null when one is missing (no fetch), is no blob
 * or has another size than its tree entry.
 */
export function readBlobs(git: AuditGit, entries: readonly TreeEntry[]): Buffer[] | null {
  if (entries.some((e) => !isFileEntry(e) || e.size === null || !OID.test(e.oid))) return null;
  const total = entries.reduce((sum, e) => sum + (e.size ?? 0) + e.oid.length + 32, 0);
  const out = run(
    git,
    ["cat-file", "--batch"],
    total + 1,
    entries.map((e) => `${e.oid}\n`).join(""),
  );
  if (out === null) return null;
  const blobs: Buffer[] = [];
  let at = 0;
  for (const { oid, size } of entries) {
    const end = out.indexOf(0x0a, at);
    if (end === -1 || out.toString("latin1", at, end) !== `${oid} blob ${String(size)}`)
      return null;
    const start = end + 1;
    blobs.push(out.subarray(start, start + (size ?? 0)));
    at = start + (size ?? 0) + 1;
  }
  return at === out.length ? blobs : null;
}
