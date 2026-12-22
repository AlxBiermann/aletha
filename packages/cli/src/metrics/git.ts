import { spawnSync } from "node:child_process";
import {
  CHANGE_LOG_FORMAT,
  MetricsError,
  ROUNDS_FILE,
  USAGE_FILE,
  parseChangeLog,
} from "@aletha/core";
import type { BundleEntry, BundleFiles, LoggedCommit } from "@aletha/core";

/** A refusal of a `metrics` command: its lines go to stderr and the command exits 1. */
export class MetricsFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

/**
 * Options before every git command so that no config of the repository being read starts a
 * program or changes the output: no pager, no replace objects, no signature check (it would run
 * `gpg.program`), no fsmonitor, UTF-8 messages.
 */
const SAFE = [
  "--no-pager",
  "--no-replace-objects",
  "-c",
  "log.showSignature=false",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "i18n.logOutputEncoding=UTF-8",
];

/**
 * Runs a reading git command in `cwd`; stdout, or `null` on a non-zero exit with `allowFailure`.
 * `GIT_NO_LAZY_FETCH`: no fetch of a missing object from a promisor remote (it would go online
 * and run ssh).
 */
function git(args: readonly string[], cwd: string, allowFailure = false): string | null {
  const result = spawnSync("git", [...SAFE, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw new MetricsFailure([`metrics: cannot run git: ${result.error.message}`]);
  if (result.status === 0) return result.stdout;
  if (allowFailure) return null;
  throw new MetricsFailure([`metrics: \`git ${args.join(" ")}\` failed: ${result.stderr.trim()}`]);
}

/** Refuses a clone whose history or objects are incomplete: a shallow or a partial clone. */
function refuseIncomplete(command: string, cwd: string): void {
  if (git(["rev-parse", "--is-shallow-repository"], cwd)?.trim() === "true") {
    throw new MetricsFailure([
      `${command}: this repository is a shallow clone; its history is cut off, so every count would be wrong`,
      "fix: run `git fetch --unshallow`, then try again",
    ]);
  }
  const promisor = "^(extensions\\.partialclone|remote\\..*\\.promisor)$";
  if (git(["config", "--get-regexp", promisor], cwd, true) !== null) {
    throw new MetricsFailure([
      `${command}: this repository is a partial clone; reading its bundles would fetch missing objects from its remote`,
      "fix: run it in a full clone (`git clone` without `--filter`)",
    ]);
  }
}

/**
 * The full SHA of `ref` in the repository at `cwd`. Refuses a directory outside a git repository,
 * a shallow or partial clone and a ref that names no commit.
 */
export function resolveRef(command: string, ref: string, cwd: string): string {
  if (git(["rev-parse", "--git-dir"], cwd, true) === null) {
    throw new MetricsFailure([
      `${command}: not inside a git repository; run it in the clone whose history to read`,
    ]);
  }
  refuseIncomplete(command, cwd);
  const sha = ref.startsWith("-")
    ? null
    : git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd, true);
  if (sha === null) {
    throw new MetricsFailure([
      `${command}: unknown ref ${JSON.stringify(ref)}; name a branch, tag or commit of this repository`,
    ]);
  }
  return sha.trim();
}

/** The URL of the `origin` remote of the repository at `cwd`; null without one or outside git. */
export function originUrl(cwd: string): string | null {
  return git(["remote", "get-url", "origin"], cwd, true)?.trim() ?? null;
}

/** The first-parent history of `sha`, oldest first, with the paths each commit added or modified. */
export function readFirstParentLog(sha: string, cwd: string): LoggedCommit[] {
  const log = git(
    [
      "log",
      "--first-parent",
      "--diff-merges=first-parent",
      "--reverse",
      "--no-renames",
      "--no-relative",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--name-status",
      "-z",
      `--format=${CHANGE_LOG_FORMAT}`,
      sha,
      "--",
    ],
    cwd,
  );
  try {
    return parseChangeLog(log ?? "");
  } catch (error) {
    if (!(error instanceof MetricsError)) throw error;
    throw new MetricsFailure([
      `metrics: cannot read the first-parent log of ${sha}: ${error.message}`,
      "fix: git printed a log this command cannot read; report it with the output of `git --version`",
    ]);
  }
}

/** One `git ls-tree -z -l` line: `<mode> <type> <oid> <size or ->\t<path>`. */
const TREE_ENTRY = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t(.*)$/s;

/** A bundle folder entry with its object id and size in bytes (0 for a non-blob). */
type SizedEntry = BundleEntry & { oid: string; size: number };

/** The entry of a `git ls-tree -z -l` line under `dir`; null for another line. */
function treeEntry(line: string, dir: string): SizedEntry | null {
  const match = TREE_ENTRY.exec(line);
  if (match === null) return null;
  const [, mode, type, oid = "", size = "", path = ""] = match;
  if (!path.startsWith(dir)) return null;
  const isFile = type === "blob" && (mode === "100644" || mode === "100755");
  return { name: path.slice(dir.length), isFile, oid, size: size === "-" ? 0 : Number(size) };
}

/**
 * The largest usage or rounds file read (#636, #864): a line per session or round is far below
 * it; a larger one is skipped.
 */
const SIDE_FILE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The bundle in folder `dir` (`<root><N>/`) at commit `sha`: the entries of the folder
 * (`git ls-tree`), the text of its `evidence.json`, and readers of its usage file (#636) and its
 * rounds file (#864) that read the blob only when called, and only up to `SIDE_FILE_MAX_BYTES`
 * (null without one or above); all with `git cat-file blob`, which never runs a textconv or
 * filter. Null without `evidence.json`.
 */
export function readBundleAt(sha: string, dir: string, cwd: string): BundleFiles | null {
  const listing = git(["ls-tree", "-z", "-l", "--full-tree", sha, "--", dir], cwd) ?? "";
  const found = listing.split("\0").flatMap((line) => treeEntry(line, dir) ?? []);
  const file = (name: string) => found.find((entry) => entry.name === name && entry.isFile);
  const bundle = file("evidence.json");
  if (bundle === undefined) return null;
  const reader = (name: string) => () => {
    const entry = file(name);
    return entry === undefined || entry.size > SIDE_FILE_MAX_BYTES
      ? null
      : git(["cat-file", "blob", entry.oid], cwd);
  };
  return {
    text: git(["cat-file", "blob", bundle.oid], cwd) ?? "",
    entries: found.map(({ name, isFile }) => ({ name, isFile })),
    usage: reader(USAGE_FILE),
    rounds: reader(ROUNDS_FILE),
  };
}

/** One regular file in the tree of a commit: its repo-relative path, blob id and size in bytes. */
export interface TreeFile {
  readonly path: string;
  readonly oid: string;
  readonly size: number;
}

/** One `git ls-tree -l -z` line: `<mode> <type> <oid> <size or ->\t<path>`. */
const SIZED_ENTRY = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t(.*)$/s;

function treeFile(line: string): TreeFile | null {
  const match = SIZED_ENTRY.exec(line);
  if (match === null) return null;
  const [, mode, type, oid = "", size = "", path = ""] = match;
  const regular = type === "blob" && (mode === "100644" || mode === "100755");
  return regular ? { path, oid, size: Number(size) } : null;
}

/**
 * The regular files in the whole tree of commit `sha` (`git ls-tree -r`), whatever the working
 * directory holds. A symlink (mode 120000) and a submodule entry (a commit) are not listed, so
 * nothing is followed out of the tree.
 */
export function readTreeFiles(sha: string, cwd: string): TreeFile[] {
  const listing = git(["ls-tree", "-r", "-z", "-l", "--full-tree", sha], cwd) ?? "";
  return listing.split("\0").flatMap((line) => treeFile(line) ?? []);
}

/** How much `readTreeTexts` reads: bytes per blob, bytes and blobs in all. */
export interface TextBounds {
  readonly fileBytes: number;
  readonly totalBytes: number;
  readonly files: number;
}

/**
 * What a command reads of one tree's texts: no file above 1 MiB (a contract file of this size is
 * no file the product wrote), at most 2000 files and 32 MiB in all, in the order asked. A file left
 * out counts as not read; nothing is read past the bounds, whatever the repository holds. Used by
 * `aletha level` for its signals and by `metrics hotspots` for its review records.
 */
export const TREE_TEXT_BOUNDS: TextBounds = {
  fileBytes: 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
  files: 2000,
};

/**
 * The text of each of `paths` that `files` (of `readTreeFiles`) lists, by path, read from the
 * blob (`git cat-file blob`, which runs no textconv or filter), in the order of `paths`. Left out:
 * a path the commit lacks, a blob larger than `bounds.fileBytes`, every blob once `bounds.files`
 * reads were tried (one git process each, also for a blob git cannot read), a blob that would
 * take the sum above `bounds.totalBytes`, and a blob git cannot read. Bytes that are no UTF-8
 * become U+FFFD.
 */
export function readTreeTexts(
  files: readonly TreeFile[],
  paths: readonly string[],
  cwd: string,
  bounds: TextBounds,
): Record<string, string> {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const texts = new Map<string, string>();
  let tried = 0;
  let bytes = 0;
  for (const path of paths) {
    const file = byPath.get(path);
    if (file === undefined || file.size > bounds.fileBytes) continue;
    if (tried >= bounds.files || bytes + file.size > bounds.totalBytes) continue;
    tried += 1;
    const text = git(["cat-file", "blob", file.oid], cwd, true);
    if (text === null) continue;
    bytes += file.size;
    texts.set(path, text);
  }
  return Object.fromEntries(texts);
}

/** The most blob bytes `readBlobs` asks one `git cat-file --batch` for. */
const BATCH_BYTES = 64 * 1024 * 1024;

/** `git cat-file <mode>` over `names`, one per line; its output as bytes. */
function catFile(mode: string, names: readonly string[], cwd: string): Buffer {
  const result = spawnSync("git", [...SAFE, "cat-file", mode], {
    cwd,
    input: `${names.join("\n")}\n`,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw new MetricsFailure([`metrics: cannot run git: ${result.error.message}`]);
  if (result.status === 0) return result.stdout;
  throw new MetricsFailure([
    `metrics: \`git cat-file ${mode}\` failed: ${result.stderr.toString("utf8").trim()}`,
  ]);
}

/** The blobs of one `--batch` output, in order: `<oid> blob <size>\n<bytes>\n` each. */
function batchTexts(output: Buffer): string[] {
  const texts: string[] = [];
  for (let at = 0; at < output.length;) {
    const end = output.indexOf(10, at);
    const size = Number(output.toString("utf8", at, end).split(" ")[2]);
    texts.push(output.toString("utf8", end + 1, end + 1 + size));
    at = end + size + 2;
  }
  return texts;
}

/** An object name with the blob it names; `oid` null for no blob, or one too large to read. */
interface NamedBlob {
  readonly name: string;
  readonly oid: string | null;
  readonly size: number;
}

/** The blob of each of `names`, by one `git cat-file --batch-check`. */
function findBlobs(names: readonly string[], cwd: string): NamedBlob[] {
  const format = "--batch-check=%(objecttype) %(objectname) %(objectsize)";
  const lines = catFile(format, names, cwd).toString("utf8").split("\n");
  return names.map((name, index) => {
    const [, oid, digits] = /^blob ([0-9a-f]+) (\d+)$/.exec(lines[index] ?? "") ?? [];
    const size = Number(digits ?? 0);
    if (oid === undefined || size > SIDE_FILE_MAX_BYTES) return { name, oid: null, size: 0 };
    return { name, oid, size };
  });
}

/** `blobs` in runs of at most `BATCH_BYTES`. */
function batchesOf(blobs: readonly NamedBlob[]): NamedBlob[][] {
  const batches: NamedBlob[][] = [];
  let bytes = Infinity;
  for (const blob of blobs) {
    bytes += blob.size;
    if (bytes > BATCH_BYTES) {
      batches.push([]);
      bytes = blob.size;
    }
    batches.at(-1)?.push(blob);
  }
  return batches;
}

/**
 * The text of each of `names` (`<sha>:<path>`, without a line break) in their order; null for a
 * path the commit lacks, one that is no blob and one above `SIDE_FILE_MAX_BYTES`. For many versions
 * of a file: two git processes, more only beyond `BATCH_BYTES`, never one per name. A symlink's
 * text is its target.
 */
export function* readBlobs(
  names: readonly string[],
  cwd: string,
): Generator<{ readonly name: string; readonly text: string | null }> {
  if (names.length === 0) return;
  for (const batch of batchesOf(findBlobs(names, cwd))) {
    const oids = batch.flatMap(({ oid }) => oid ?? []);
    const texts = oids.length === 0 ? [] : batchTexts(catFile("--batch", oids, cwd));
    let next = 0;
    for (const { name, oid } of batch) {
      yield { name, text: oid === null ? null : (texts[next++] ?? null) };
    }
  }
}
