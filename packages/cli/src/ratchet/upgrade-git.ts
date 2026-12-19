import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_BASE,
  UPGRADE_MAX_BYTES,
  UPGRADE_PATH,
  parseBaselineUpgrade,
  parsePolicy,
  protectedFiles,
  unownedProtectedFiles,
} from "@aletha/core";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { DEFAULT_BASELINE_PATH, baseBlob, git, gitBytes, resolveCommit } from "./base.ts";
import { RatchetFailure, parseBaselineText } from "./failure.ts";

const SAFE = [
  "--no-pager",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.ignoreCase=false",
  "-c",
  "core.fileMode=true",
  "-c",
  "core.symlinks=true",
  "-c",
  "core.checkStat=default",
  "-c",
  "core.trustctime=true",
  "-c",
  "core.untrackedCache=false",
  "-c",
  "status.submoduleSummary=false",
];

function refuse(message: string): never {
  throw new RatchetFailure([message]);
}

/** No optional locks, replacement commits or lazy fetch. A warning can mean an unreadable directory. */
function readGit(
  args: readonly string[],
  { limit = 64 * 1024 * 1024, input }: { limit?: number; input?: string | undefined } = {},
) {
  const result = git([...SAFE, ...args], { limit, input });
  if (!result.ok || result.stderr !== "") {
    refuse(`git ${args.join(" ")} failed: ${result.stderr || String(result.status)}`);
  }
  return result;
}

function blobText(commit: string, path: string): string {
  const spec = `${commit}:${path}`;
  const oid = baseBlob(commit, path, spec, readGit);
  if (oid === null) refuse(`missing ${spec}`);
  const size = Number(readGit(["cat-file", "-s", oid]).stdout);
  if (size > UPGRADE_MAX_BYTES) refuse(`${spec} exceeds ${String(UPGRADE_MAX_BYTES)} bytes`);
  return readGit(["cat-file", "blob", oid], { limit: UPGRADE_MAX_BYTES }).stdout;
}

/** Require explicit protection, not just absence from the agent allowlist. */
function checkProtection(commit: string, paths: string[]): void {
  const policy = parsePolicy(JSON.parse(blobText(commit, DEFAULT_POLICY_PATH)));
  const protectedPaths = new Set(
    protectedFiles(paths, policy.protectedPaths).map(({ file }) => file),
  );
  const missing =
    paths.find((path) => !protectedPaths.has(path)) ??
    unownedProtectedFiles(paths, policy)[0]?.file;
  if (missing !== undefined)
    refuse(`${missing} must be owner-protected in ${DEFAULT_POLICY_PATH} at the base`);
}

/** Disable clean/process filters even when Git rehashes a touched file for status. */
function statusOptions(dir: string): string[] {
  const keys = readGit(["-C", dir, "config", "--name-only", "--list", "-z"]).stdout.split("\0");
  const options: string[] = [];
  for (const key of keys) {
    if (/^(extensions\.partialclone|remote\..*\.promisor)$/.test(key)) {
      refuse("use a full clone; reading a partial clone may fetch objects");
    }
    if (/^filter\..*\.(clean|smudge|process|required)$/s.test(key)) {
      if (key.includes("=")) refuse("cannot safely disable a filter with '=' in its name");
      options.push("-c", `${key}=${key.endsWith(".required") ? "false" : ""}`);
    }
  }
  return options;
}

/** Reject aliases of a file or directory (including an apparent absence of the proposal). */
function remember(path: string, names: Map<string, string>): void {
  let prefix = "";
  for (const part of path.split("/")) {
    prefix = prefix === "" ? part : `${prefix}/${part}`;
    const folded = prefix.normalize("NFKC").toUpperCase().toLowerCase();
    const prior = names.get(folded);
    if (prior !== undefined && prior !== prefix) refuse(`ambiguous paths: ${prior} and ${prefix}`);
    names.set(folded, prefix);
  }
}

/** Only an empty, uninitialized gitlink can lack its own checkout. Never discover a parent repo. */
function checkSubmodule(dir: string, oid: string): void {
  if (!lstatSync(dir).isDirectory()) refuse(`${dir}: expected a submodule directory`);
  if (!lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) {
    if (readdirSync(dir).length !== 0) refuse(`${dir}: expected an empty or initialized submodule`);
    return;
  }
  if (cleanHead(dir, []) !== oid) refuse(`${dir}: submodule HEAD differs from the index`);
}

/** Hash a symlink's target bytes, never the file it points to. */
function checkLink(path: string, oid: string): void {
  const bytes = readlinkSync(path, { encoding: "buffer" });
  const hash = createHash(oid.length === 64 ? "sha256" : "sha1");
  hash.update(`blob ${String(bytes.length)}\0`);
  if (hash.update(bytes).digest("hex") !== oid) refuse(`${path}: expected a clean symlink`);
}

/** Git's C quoting accepts three octal digits, not JSON's Unicode escapes. */
function quotePath(path: string): string {
  const escaped = path.replace(/["\\\p{Cc}]/gu, (char) => {
    const byte = char.charCodeAt(0);
    return byte < 128 ? `\\${byte.toString(8).padStart(3, "0")}` : char;
  });
  return `"${escaped}"`;
}

/** Only safe built-in checkout conversions (e.g. EOL and ident), never an external driver. */
function checkCheckout(dir: string, options: readonly string[], file: string, oid: string): void {
  const checkout = gitBytes(["-C", dir, "cat-file", "--filters", `--path=${file}`, oid], {
    options: [...SAFE, ...options],
    limit: 256 * 1024 * 1024,
  });
  if (checkout.status !== 0 || checkout.stderr.length !== 0) {
    refuse(`cannot read the safe checkout of ${file}: ${checkout.stderr.toString().trim()}`);
  }
  if (!checkout.stdout.equals(readFileSync(join(dir, file)))) {
    refuse(`${file}: expected clean content matching the blob or its checkout`);
  }
}

/**
 * Status can reuse a cached stat, and cleaning before hashing can discard real edits (ident).
 * Hash raw bytes in one batch; only converted files need a separate exact checkout comparison.
 * --stdin-paths reads one C-quoted name per line, not shell arguments.
 */
function checkContents(dir: string, options: readonly string[], files: Map<string, string>): void {
  if (files.size === 0) return;
  const input = [...files.keys()].map(quotePath).join("\n");
  const args = ["-C", dir, ...options, "hash-object", "--no-filters", "--stdin-paths"];
  const hashes = readGit(args, { input }).stdout.split("\n");
  if (hashes.pop() !== "" || hashes.length !== files.size) refuse("incomplete Git file hashes");
  let index = 0;
  for (const [file, oid] of files) {
    if (hashes[index++] !== oid) checkCheckout(dir, options, file, oid);
  }
}

/** Status normally omits assume-unchanged and skip-worktree entries. Never trust a partial view. */
function checkIndex(dir: string, paths: readonly string[], options: readonly string[]): void {
  const files = new Map<string, string>();
  const names = new Map<string, string>();
  for (const path of paths) remember(path, names);
  const listed = readGit(["-C", dir, "ls-files", "--cached", "--stage", "-v", "-z"]).stdout;
  for (const entry of listed.split("\0")) {
    if (entry === "") continue;
    const match = /^H (\d{6}) ([0-9a-f]+) 0\t(.+)$/s.exec(entry);
    if (!match) refuse("expected a clean, fully checked-out index");
    const [, mode, oid = "", path = ""] = match;
    remember(path, names);
    const file = join(dir, path);
    if (mode === "160000") checkSubmodule(file, oid);
    else if (mode === "120000") checkLink(file, oid);
    else if (lstatSync(file).isFile()) files.set(path, oid);
    else refuse(`${path}: expected a regular file`);
  }
  checkContents(dir, options, files);
}

function cleanHead(dir: string, paths: readonly string[]): string {
  const root = readGit([
    "-C",
    dir,
    "rev-parse",
    "--show-prefix",
    "--is-inside-work-tree",
    "--is-shallow-repository",
  ]);
  if (root.stdout !== "\ntrue\nfalse\n")
    refuse("run at the repository root in a non-shallow checkout");
  const options = statusOptions(dir);
  const head = resolveCommit("HEAD", (args) => readGit(["-C", dir, ...args]));
  // Check gitlink changes here, but inspect each worktree ourselves with its own filter and
  // index checks. Git's recursive status would run local filters and honor hidden-file settings.
  const status = readGit([
    "-C",
    dir,
    ...options,
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--ignore-submodules=dirty",
    "--untracked-files=all",
  ]);
  if (status.stdout !== "")
    refuse("expected a clean committed candidate; check staged, unstaged and untracked files");
  checkIndex(dir, paths, options);
  return head;
}

function editedBlob(header: string, path: string): string {
  const match = /^:(100644|100755) \1 ([0-9a-f]+) ([0-9a-f]+) M$/.exec(header);
  const blob = match?.[3];
  if (!blob || blob === match[2]) {
    refuse(`${path}: only edits to existing regular files without mode changes qualify`);
  }
  for (const oid of [match[2], blob]) {
    if (!oid || readGit(["cat-file", "-t", oid]).stdout !== "blob\n") {
      refuse(`${path}: expected both versions to be available as blobs`);
    }
  }
  return blob;
}

/** Raw -z supplies one header and one literal path per entry when rename folding is off. */
function treeDiff(from: string, head: string) {
  const diff = readGit([
    "--literal-pathspecs",
    "diff-tree",
    "-r",
    "--raw",
    "--no-commit-id",
    "--no-abbrev",
    "-z",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    "--ignore-submodules=none",
    from,
    head,
    "--",
  ]);
  const entries = diff.stdout.split("\0");
  if (entries.pop() !== "" || entries.length % 2 !== 0) refuse("incomplete Git diff");
  const headers = new Map<string, string>();
  for (let i = 0; i < entries.length; i += 2) {
    const path = entries[i + 1] ?? "";
    if (!path || headers.has(path)) refuse("ambiguous Git diff");
    headers.set(path, entries[i] ?? "");
  }
  return headers;
}

function changedBlobs(from: string, head: string) {
  const changes = [];
  for (const [path, header] of treeDiff(from, head)) {
    changes.push({ path, blob: editedBlob(header, path) });
  }
  if (changes.length === 0) refuse("no config or pin edits relative to the base");
  return changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Resolve the exact remote-tracking ref once; neither tags nor branch-local policy can stand in. */
function upgradeBase(ref: string): string {
  if (ref !== DEFAULT_BASE) refuse(`use --base ${DEFAULT_BASE}`);
  const from = readGit(["show-ref", "--verify", "--hash", ref]).stdout.trim();
  if (resolveCommit(from, readGit) !== from) refuse(`${ref} must point directly to a commit`);
  return from;
}

export function upgradeCandidate(ref: string, baselinePath: string) {
  const head = cleanHead(".", [DEFAULT_POLICY_PATH, baselinePath, UPGRADE_PATH]);
  const from = upgradeBase(ref);
  readGit(["merge-base", "--is-ancestor", from, head]);
  const changes = changedBlobs(from, head);
  const paths = [UPGRADE_PATH, ...changes.map(({ path }) => path)];
  checkProtection(from, paths);
  if (baseBlob(from, UPGRADE_PATH, UPGRADE_PATH, readGit) !== null)
    refuse(`${UPGRADE_PATH} already exists at the base`);
  const base = parseBaselineText(blobText(from, baselinePath), `invalid base ${baselinePath}`);
  return { from, changes, base };
}

/** Even the ordinary path must use A, not a second resolution after the proposal lookup. */
export function reviewedBase() {
  if (readGit(["rev-parse", "--show-prefix"]).stdout !== "\n")
    refuse("run this ratchet command at the repository root");
  const options = [...SAFE, ...statusOptions(".")];
  const commit = upgradeBase(DEFAULT_BASE);
  return { ref: DEFAULT_BASE, commit, read: { options, limit: 256 * 1024 * 1024 } };
}

function approval(commit: string) {
  const original = blobText(commit, DEFAULT_BASELINE_PATH);
  const base = parseBaselineText(original, "invalid base baseline");
  const proposal = parseBaselineUpgrade(blobText(commit, UPGRADE_PATH), base);
  const { from, changes } = proposal;
  const parent = readGit(["rev-parse", "--verify", `${commit}^1`]).stdout.trim();
  if (parent !== from)
    refuse("stale proposal: from must be the immediate first parent of the base");
  const diff = treeDiff(from, commit);
  if (diff.size !== 1 || !diff.get(UPGRADE_PATH)?.endsWith(" A")) {
    refuse(`approval must add only ${UPGRADE_PATH} to its parent`);
  }
  const paths = [UPGRADE_PATH, ...changes.map(({ path }) => path)];
  checkProtection(from, paths);
  checkProtection(commit, paths);
  return { proposal, base, original };
}

/**
 * A deletion alone cancels even a stale proposal. Otherwise verify the complete transition.
 * Return the committed baseline only when replaced: before writing it must still be A's;
 * a gate must instead require the replacement and compare it with the canonical target.
 */
export function reviewedTransition(commit: string) {
  if (baseBlob(commit, UPGRADE_PATH, UPGRADE_PATH, readGit) === null) return null;
  const head = resolveCommit("HEAD", readGit);
  if (baseBlob(head, UPGRADE_PATH, UPGRADE_PATH, readGit) !== null) return null;
  const diff = treeDiff(commit, head);
  if (!diff.get(UPGRADE_PATH)?.endsWith(" D")) refuse(`expected deletion of ${UPGRADE_PATH}`);
  diff.delete(UPGRADE_PATH);
  if (diff.size === 0) return null;

  const paths = [DEFAULT_POLICY_PATH, DEFAULT_BASELINE_PATH, UPGRADE_PATH];
  if (cleanHead(".", paths) !== head) refuse("HEAD changed during the comparison");
  if (lstatSync(UPGRADE_PATH, { throwIfNoEntry: false })) refuse(`remove ${UPGRADE_PATH}`);
  readGit(["merge-base", "--is-ancestor", commit, head]);
  const approved = approval(commit);
  const replacement = checkedReplacement(diff, head, approved.proposal.changes);
  return { ...approved, replacement };
}

function checkedReplacement(
  diff: Map<string, string>,
  head: string,
  changes: readonly { path: string; blob: string }[],
) {
  for (const { path, blob } of changes) {
    const header = diff.get(path);
    if (!header || editedBlob(header, path) !== blob) refuse(`${path}: expected the approved blob`);
    diff.delete(path);
  }
  const baseline = diff.get(DEFAULT_BASELINE_PATH);
  diff.delete(DEFAULT_BASELINE_PATH);
  if (diff.size !== 0) refuse(`unexpected edit: ${JSON.stringify(diff.keys().next().value)}`);
  if (baseline === undefined) return null;
  editedBlob(baseline, DEFAULT_BASELINE_PATH);
  return blobText(head, DEFAULT_BASELINE_PATH);
}
