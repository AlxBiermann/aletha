import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { Hash } from "node:crypto";
import { closeSync, lstatSync, openSync, readSync, readlinkSync } from "node:fs";
import { EVIDENCE_ROOT, ROUNDS_FILE, USAGE_FILE, gitEnv } from "@aletha/core";

// The fingerprint of a git work tree (#731, docs/architecture/session-start.md): what `aletha hook
// start` records when a session starts and the stop hook compares at its end. It changes with any
// change git can see, whichever tool made it: the checked-out branch, HEAD, the index, a tracked or
// untracked file (a second edit of an already modified one too). Git-ignored files do not count,
// nor does a change inside an untracked nested repository or a submodule (see `entry`).

/**
 * Aletha's own cache never counts, ignored or not: the hooks write their records and state there
 * while the session runs (the session records, the stop hook's state, `blocked-<N>`). Filtered
 * here rather than by a pathspec, which `GIT_LITERAL_PATHSPECS` and its kin would change.
 */
const OWN_CACHE = Buffer.from(".aletha/.cache/");

/** `text` with every regex metacharacter escaped, to match it literally. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The files the stop hook appends to in a ticket's bundle (`evidenceUsagePath`,
 * `evidenceRoundsPath` of `@aletha/core`) never count either: a judged stop of another session
 * writes them, and so would make every session that started before it look changed (#865). Built
 * from core's names, so it follows where the hook writes.
 */
const HOOK_RECORD = new RegExp(
  `^${literal(EVIDENCE_ROOT)}[1-9][0-9]*/(?:${literal(USAGE_FILE)}|${literal(ROUNDS_FILE)})$`,
);

/** Whether `path` is left out of the fingerprint: under the own cache, or a hook record. */
function leftOut(path: Buffer): boolean {
  if (path.subarray(0, OWN_CACHE.length).equals(OWN_CACHE)) return true;
  return HOOK_RECORD.test(path.toString("latin1"));
}

/** sha256 of `text` (UTF-8) as 64 lowercase hex characters. */
export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Fields before the path of each porcelain v2 entry kind (`git status --porcelain=v2`): ordinary
 * `1`, renamed or copied `2` (its original path follows as the next NUL-terminated record),
 * unmerged `u`, untracked `?`. `#` headers carry no path.
 */
const FIELDS_BEFORE_PATH: Readonly<Record<string, number>> = { "1": 8, "2": 9, u: 10, "?": 1 };

/** One read buffer, reused: the fingerprint reads one file at a time. */
const CHUNK = Buffer.allocUnsafe(1 << 16);

/** git's exit status and output as bytes (paths in `-z` output are raw, not UTF-8 text). */
function git(args: readonly string[], root: string, env: NodeJS.ProcessEnv) {
  const result = spawnSync("git", args, { cwd: root, env });
  // @types/node types both as Buffers, but they are null when git could not be spawned.
  const streams: { stdout: Buffer | null; stderr: Buffer | null } = result;
  const err = result.error?.message ?? streams.stderr?.toString("utf8") ?? "";
  return { status: result.status, out: streams.stdout ?? Buffer.alloc(0), err: err.trim() };
}

/** `git <args>`'s stdout when it exits 0; exit 1 without a message is `quiet`, if given; else a failure. */
function answer(args: readonly string[], root: string, env: NodeJS.ProcessEnv, quiet?: string) {
  const result = git(args, root, env);
  if (result.status === 0) return result.out;
  if (quiet !== undefined && result.status === 1 && result.err === "") return Buffer.from(quiet);
  const cause = result.err.split("\n")[0] ?? "";
  throw new Error(`\`git ${args.join(" ")}\` failed: ${cause}`);
}

/** The NUL-terminated records of `-z` output. */
function records(out: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (let end = out.indexOf(0); end !== -1; end = out.indexOf(0, start)) {
    parts.push(out.subarray(start, end));
    start = end + 1;
  }
  return parts;
}

/** `record` after its first `fields` space-separated fields: the path, which may hold spaces. */
function afterFields(record: Buffer, fields: number): Buffer {
  let at = -1;
  for (let field = 0; field < fields; field += 1) at = record.indexOf(0x20, at + 1);
  return record.subarray(at + 1);
}

/** One status entry: its NUL-terminated records as git printed them, and the paths they name. */
interface StatusEntry {
  readonly records: readonly Buffer[];
  readonly paths: readonly Buffer[];
}

/**
 * The entries of `git status --porcelain=v2 -z`, a rename's original path included, with the
 * paths `leftOut` names dropped: an entry whose every path is one is left out, while a rename into
 * or out of the cache or a hook record keeps its record and its other path (a tracked file
 * deleted by moving it into the cache still counts).
 */
function statusEntries(status: Buffer): StatusEntry[] {
  const parts = records(status);
  const entries: StatusEntry[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const record = parts[index] ?? Buffer.alloc(0);
    const fields = FIELDS_BEFORE_PATH[String.fromCharCode(record[0] ?? 0)];
    if (fields === undefined) continue;
    // A rename or copy: the original path is the next record.
    const lines = [record];
    if (record[0] === 0x32) {
      index += 1;
      lines.push(parts[index] ?? Buffer.alloc(0));
    }
    const named = [afterFields(record, fields), ...lines.slice(1)];
    const paths = named.filter((path) => !leftOut(path));
    if (paths.length > 0) entries.push({ records: lines, paths });
  }
  return entries;
}

/** sha256 of a regular file's content, read in chunks so a large file is never held whole. */
function contentHash(path: Buffer): string {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    for (let read = readSync(fd, CHUNK); read > 0; read = readSync(fd, CHUNK)) {
      hash.update(CHUNK.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * What the work tree holds at `path`: nothing (deleted), a symlink's target (never followed), a
 * regular file's executable bit and content hash, or `other` for a directory. Such a directory is
 * an untracked nested repository (`? nested/`) or a submodule: what changes inside it is left
 * out, apart from what the submodule's own status line shows (a new commit, `S.M.` once dirty).
 */
function entry(path: Buffer): string {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return "absent";
  if (stat.isSymbolicLink()) {
    const target = readlinkSync(path, { encoding: "buffer" });
    return `link ${createHash("sha256").update(target).digest("hex")}`;
  }
  if (!stat.isFile()) return "other";
  return `${(stat.mode & 0o111) === 0 ? "file" : "exec"} ${contentHash(path)}`;
}

/** Adds `parts` to `hash`, each followed by a NUL, so no two sequences of parts hash alike. */
function add(hash: Hash, ...parts: readonly (string | Buffer)[]): void {
  for (const part of parts) hash.update(part).update("\0");
}

/**
 * The fingerprint of the work tree whose top level is `root`, as 64 hex characters: sha256 over
 * the branch (`git symbolic-ref HEAD`, `detached` without one), HEAD's oid (`unborn` before the
 * first commit), and, for every entry `git status --porcelain=v2 -z --untracked-files=all` lists,
 * its records and what the work tree holds at each path it names. Aletha's own cache and the stop
 * hook's records in a ticket's bundle are left out. Throws when git fails or a listed file cannot
 * be read.
 */
export function workTreeFingerprint(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const clean = gitEnv(env);
  const hash = createHash("sha256");
  const branch = answer(["symbolic-ref", "--quiet", "HEAD"], root, clean, "detached");
  const head = answer(["rev-parse", "--verify", "--quiet", "HEAD"], root, clean, "unborn");
  // No optional locks: a fingerprint must not refresh the index under a running git command.
  const status = answer(
    ["--no-optional-locks", "status", "--porcelain=v2", "-z", "--untracked-files=all"],
    root,
    clean,
  );
  add(hash, "branch", branch, "head", head);
  const prefix = Buffer.from(`${root}/`);
  for (const { records: lines, paths } of statusEntries(status)) {
    add(hash, "entry", ...lines);
    for (const path of paths) add(hash, path, entry(Buffer.concat([prefix, path])));
  }
  return hash.digest("hex");
}
