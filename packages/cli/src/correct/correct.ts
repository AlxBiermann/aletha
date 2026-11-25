import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CORRECTIONS_PATH,
  CorrectionError,
  DISMISSED,
  EVIDENCE_ROOTS,
  GITHUB_SIGNAL_PREFIXES,
  SIGNAL_PREFIXES,
  UNCLASSIFIED,
  awaitingTriage,
  collectCorrections,
  formatCorrectionIssue,
  githubRepo,
  isIsoDate,
  newCorrections,
  parseCommitLog,
  parseCorrection,
  parseCorrectionQueue,
  parseReviewAdditions,
  queueAppendix,
  reviewRecordGlobs,
  unenforcedClasses,
} from "@trellis/core";
import type { AddedReview, CollectResult, CollectScope, Correction } from "@trellis/core";
import { readGithubSignals } from "./github.ts";
import type { GithubSignals, OriginRepo } from "./github.ts";

/** The branch whose history `collect` reads. */
const BRANCH = "main";

/** A refusal: its lines go to stderr and the command exits 1. */
export class CorrectFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

/** The refusal outside a git repository (git ran and found none). */
export class NotInRepository extends CorrectFailure {}

/** Runs git in `cwd`; returns stdout, or `null` on a non-zero exit when `allowFailure` is set. */
function git(args: readonly string[], cwd: string, allowFailure = false): string | null {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw new CorrectFailure([`correct: cannot run git: ${result.error.message}`]);
  if (result.status === 0) return result.stdout;
  if (allowFailure) return null;
  throw new CorrectFailure([`correct: \`git ${args.join(" ")}\` failed: ${result.stderr.trim()}`]);
}

/** Root of the git repository of the working directory; `hint` ends the refusal outside one. */
function repoRoot(hint: string): string {
  const root = git(["rev-parse", "--show-toplevel"], process.cwd(), true);
  if (root === null) throw new NotInRepository([`correct: not inside a git repository; ${hint}`]);
  return root.trim();
}

/** `path` relative to the repository `root` with `/` separators, or `null` when outside it. */
function repoRelative(root: string, path: string): string | null {
  let real = path;
  try {
    // git reports `root` with symlinks resolved; resolve the queue's directory the same way.
    real = join(realpathSync(dirname(path)), basename(path));
  } catch {
    // The directory is missing: compare the path as given.
  }
  const rel = relative(root, real);
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? null : rel.split(sep).join("/");
}

/** The queue to work on: `--file` relative to the cwd, else the queue at the repo root. */
export interface Queue {
  /** As the user names it in messages. */
  readonly shown: string;
  readonly path: string;
}

export function queueAt(file: string | undefined, root?: string): Queue {
  if (file !== undefined) return { shown: file, path: resolve(file) };
  const repo = root ?? repoRoot("run it in one, or pass --file <path>");
  return { shown: CORRECTIONS_PATH, path: join(repo, CORRECTIONS_PATH) };
}

/** Reads and validates the queue; a missing file is an empty queue. */
function readQueue(queue: Queue): { text: string; entries: Correction[] } {
  let text: string;
  try {
    text = readFileSync(queue.path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: "", entries: [] };
    throw new CorrectFailure([
      `correct: cannot read ${queue.shown}: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
  try {
    return { text, entries: parseCorrectionQueue(text) };
  } catch (error) {
    if (!(error instanceof CorrectionError)) throw error;
    throw new CorrectFailure([
      `correct: ${queue.shown} is invalid; nothing written`,
      ...error.issues.map(({ line, key, message }) =>
        line === null
          ? `  ${formatCorrectionIssue({ line, key, message })}`
          : `  ${queue.shown}:${String(line)}: ${formatCorrectionIssue({ line: null, key, message })}`,
      ),
      "fix: correct each named line; the line format is in the `correct` skill",
    ]);
  }
}

/**
 * The file a write of `path` replaces: an existing queue's real path (through a symlink) with its
 * permission bits, else `path` itself.
 */
function writeTarget(path: string): { path: string; mode: number | null } {
  try {
    const real = realpathSync(path);
    return { path: real, mode: statSync(real).mode & 0o7777 };
  } catch {
    return { path, mode: null };
  }
}

/**
 * Writes the queue as `existing` plus `entries`, creating it and its directory when missing: once,
 * through a temp file next to it renamed over it (a symlinked queue's target, keeping its mode),
 * so a failed write leaves the queue as it was.
 */
function append(queue: Queue, existing: string, entries: readonly Correction[]): void {
  if (entries.length === 0) return;
  const target = writeTarget(queue.path);
  const temp = `${target.path}.${String(process.pid)}.tmp`;
  try {
    mkdirSync(dirname(target.path), { recursive: true });
    writeFileSync(temp, existing + queueAppendix(existing, entries));
    if (target.mode !== null) chmodSync(temp, target.mode);
    renameSync(temp, target.path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw new CorrectFailure([
      `correct: cannot write ${queue.shown}: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
}

/** Today's date in the local time zone, `YYYY-MM-DD`. */
function localToday(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part, i) => String(part).padStart(i === 0 ? 4 : 2, "0"))
    .join("-");
}

export interface AddOptions {
  readonly class: string;
  readonly source: string;
  readonly note: string;
  readonly file?: string | undefined;
}

function add(options: AddOptions): void {
  const queue = queueAt(options.file);
  const { text } = readQueue(queue);
  let entry: Correction;
  try {
    entry = parseCorrection({
      date: localToday(),
      class: options.class,
      source: options.source,
      note: options.note,
      rule: null,
    });
  } catch (error) {
    if (!(error instanceof CorrectionError)) throw error;
    throw new CorrectFailure([
      "correct add: invalid entry; nothing written",
      ...error.issues.map((issue) => `  ${formatCorrectionIssue(issue)}`),
    ]);
  }
  append(queue, text, [entry]);
  console.log(`correct add: appended ${entry.class} (${entry.date}) to ${queue.shown}`);
}

export interface CollectOptions {
  readonly since: string;
  readonly file?: string | undefined;
  readonly github?: string | undefined;
}

/**
 * Reads the review records (`<root><N>/review.json`, one pathspec per evidence root of `roots`)
 * each commit of `ref` added, by SHA, in one `git log` with the root commit and rename detection
 * as `diffOf` has them: a record moved from one root to another pairs as a rename and is not new.
 * The record's text is read at that commit only when asked for.
 */
function reviewsAddedOn(
  ref: string,
  root: string,
  roots: readonly string[],
): (sha: string) => AddedReview[] {
  const log = git(
    [
      "-c",
      "log.showSignature=false",
      "-c",
      "log.showRoot=true",
      "log",
      ref,
      "--no-merges",
      "--find-renames",
      "--diff-filter=A",
      "--name-only",
      "--format=%x00%H",
      "--",
      ...reviewRecordGlobs(roots).map((glob) => `:(glob)${glob}`),
    ],
    root,
  );
  const added = parseReviewAdditions(log ?? "", roots);
  return (sha) =>
    (added.get(sha) ?? []).map((path) => ({
      path,
      text: git(["cat-file", "blob", `${sha}:${path}`], root) ?? "",
    }));
}

function collect({ since, file, github: snapshotFile }: CollectOptions): void {
  if (!isIsoDate(since)) {
    throw new CorrectFailure([
      `correct collect: --since must be a YYYY-MM-DD date, got ${JSON.stringify(since)}`,
    ]);
  }
  const root = repoRoot("collect reads the history of a repository's main branch");
  const queue = queueAt(file, root);
  const { text, entries } = readQueue(queue);
  const remote = git(["remote", "get-url", "origin"], root, true);
  const github = remote === null ? null : githubRepo(remote);
  // The snapshot and the policy are checked before git history is read.
  const signals = githubSignals(snapshotFile, since, root, github);
  // The queue itself holds the text of collected comments: scanning it would collect them again.
  const skipPaths = new Set([CORRECTIONS_PATH, repoRelative(root, queue.path) ?? CORRECTIONS_PATH]);
  const fromGit = collectFromHistory(root, since, { github, skipPaths });
  const candidates = [...fromGit.entries, ...(signals?.entries ?? [])];
  const added = newCorrections(entries, candidates);
  append(queue, text, added);
  const queued = candidates.length - added.length;
  printCollected(queue, since, { signals, skipped: fromGit.skipped, added, queued });
}

/**
 * The entries `collect` reads from the history of `main` in the repository at `root`: commits
 * since `since` (`collectCorrections`), review records and skipped comments under every evidence
 * root of `scope.roots` (`EVIDENCE_ROOTS` when absent). Refuses a repository without `main`.
 */
export function collectFromHistory(
  root: string,
  since: string,
  scope: CollectScope,
): CollectResult {
  const ref = `refs/heads/${BRANCH}`;
  if (git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], root, true) === null) {
    throw new CorrectFailure([`correct collect: no branch ${BRANCH} in this repository`]);
  }
  // No `--since` for git: it stops at the first older commit (clock skew) and reads small values
  // as no epoch. The cut is on each commit's own committer date (`%cs`) in `collectCorrections`.
  const log = git(
    [
      "-c",
      "log.showSignature=false",
      "log",
      ref,
      "--no-merges",
      "--reverse",
      "-z",
      "--format=%H%x1f%cs%x1f%s%x1f%b",
      "--",
    ],
    root,
  );
  const diffOf = (sha: string) =>
    git(
      [
        "-c",
        "core.quotePath=false",
        "diff-tree",
        "-p",
        "-r",
        "-U0",
        "--root",
        "--no-commit-id",
        "--find-renames",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        sha,
        "--",
      ],
      root,
    ) ?? "";
  const commits = parseCommitLog(log ?? "");
  const addedReviews = reviewsAddedOn(ref, root, scope.roots ?? EVIDENCE_ROOTS);
  return collectCorrections(commits, since, { diff: diffOf, addedReviews }, scope);
}

/** The `--github` input: `null` without the option; a refusal is a `CorrectFailure`. */
function githubSignals(
  file: string | undefined,
  since: string,
  root: string,
  origin: OriginRepo | null,
): GithubSignals | null {
  if (file === undefined) return null;
  const signals = readGithubSignals(file, since, root, origin);
  if ("refusal" in signals) throw new CorrectFailure(signals.refusal);
  return signals;
}

/** What one `collect` found: the GitHub input, skipped records, added and known entries. */
interface Collected {
  readonly signals: GithubSignals | null;
  readonly skipped: readonly string[];
  readonly added: readonly Correction[];
  readonly queued: number;
}

/**
 * Prints the snapshot line (with `--github`), the `skipped …` lines, one `+ <class> <source>` line
 * per added entry and the summary line, which counts the GitHub kinds only with `--github`.
 */
function printCollected(queue: Queue, since: string, collected: Collected): void {
  const { signals, skipped, added, queued } = collected;
  if (signals !== null) console.log(signals.line);
  for (const line of skipped) console.log(`skipped ${line}`);
  for (const entry of added) console.log(`+ ${entry.class} ${entry.source}`);
  const kinds =
    signals === null ? SIGNAL_PREFIXES : { ...SIGNAL_PREFIXES, ...GITHUB_SIGNAL_PREFIXES };
  console.log(
    `correct collect: ${String(added.length)} entr${added.length === 1 ? "y" : "ies"} added to ${queue.shown} (${countsByKind(added, kinds)}), ${String(queued)} already queued; ${BRANCH} since ${since}`,
  );
}

/**
 * `<n> <kind>` per signal kind of `kinds`, in its order, from the note prefix of each added entry:
 * `1 revert, 0 …`.
 */
function countsByKind(added: readonly Correction[], kinds: Record<string, string>): string {
  return Object.entries(kinds)
    .map(([kind, prefix]) => {
      const count = added.filter(({ note }) => note.startsWith(prefix)).length;
      return `${String(count)} ${kind}`;
    })
    .join(", ");
}

/** Where an agent or human reads how to triage `unclassified` entries. */
const TRIAGE_GUIDE = ".agents/skills/correct/references/triage.md";

function report({ file }: { readonly file?: string | undefined }): void {
  const { entries } = readQueue(queueAt(file));
  for (const { class: name, count } of unenforcedClasses(entries)) {
    console.log(`${name} ${String(count)}`);
  }
  const waiting = awaitingTriage(entries);
  if (waiting > 0) {
    console.log(
      `triage: ${String(waiting)} ${waiting === 1 ? "entry is" : "entries are"} ${UNCLASSIFIED}; give each a class or ${DISMISSED} (${TRIAGE_GUIDE})`,
    );
  }
}

/** Runs one `correct` action; prints a refusal to stderr and returns the exit code. */
export function runCorrect(
  ...action:
    | [kind: "add", options: AddOptions]
    | [kind: "collect", options: CollectOptions]
    | [kind: "report", options: { readonly file?: string | undefined }]
): number {
  try {
    if (action[0] === "add") add(action[1]);
    else if (action[0] === "collect") collect(action[1]);
    else report(action[1]);
    return 0;
  } catch (error) {
    if (!(error instanceof CorrectFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
