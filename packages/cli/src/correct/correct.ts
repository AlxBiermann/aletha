import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  CORRECTIONS_PATH,
  CorrectionError,
  collectCorrections,
  formatCorrectionIssue,
  githubRepo,
  isIsoDate,
  newCorrections,
  parseCommitLog,
  parseCorrection,
  parseCorrectionQueue,
  queueAppendix,
  unenforcedClasses,
} from "@trellis/core";
import type { Correction } from "@trellis/core";

/** The branch whose history `collect` reads. */
const BRANCH = "main";
/**
 * Committer time zones lie within UTC−12…UTC+14: a commit dated D in its own zone is at most 14 h
 * before D 00:00 UTC.
 */
const MAX_ZONE_AHEAD_S = 14 * 60 * 60;

/** A refusal: its lines go to stderr and the command exits 1. */
class CorrectFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

/** Runs git in `cwd`; returns stdout, or `null` on a non-zero exit when `allowFailure` is set. */
function git(args: readonly string[], cwd: string, allowFailure = false): string | null {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw new CorrectFailure([`correct: cannot run git: ${result.error.message}`]);
  if (result.status === 0) return result.stdout;
  if (allowFailure) return null;
  throw new CorrectFailure([`correct: \`git ${args.join(" ")}\` failed: ${result.stderr.trim()}`]);
}

/** Root of the git repository of the working directory. */
function repoRoot(): string {
  const root = git(["rev-parse", "--show-toplevel"], process.cwd(), true);
  if (root === null) {
    throw new CorrectFailure([
      "correct: not inside a git repository; run it in one, or pass --file <path>",
    ]);
  }
  return root.trim();
}

/** The queue to work on: `--file` relative to the cwd, else the queue at the repo root. */
interface Queue {
  /** As the user names it in messages. */
  readonly shown: string;
  readonly path: string;
}

function queueAt(file: string | undefined, root?: string): Queue {
  if (file !== undefined) return { shown: file, path: resolve(file) };
  return { shown: CORRECTIONS_PATH, path: join(root ?? repoRoot(), CORRECTIONS_PATH) };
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

/** Appends `entries` to the queue, creating it and its directory when missing. */
function append(queue: Queue, existing: string, entries: readonly Correction[]): void {
  if (entries.length === 0) return;
  mkdirSync(dirname(queue.path), { recursive: true });
  appendFileSync(queue.path, queueAppendix(existing, entries));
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
}

function collect({ since, file }: CollectOptions): void {
  if (!isIsoDate(since)) {
    throw new CorrectFailure([
      `correct collect: --since must be a YYYY-MM-DD date, got ${JSON.stringify(since)}`,
    ]);
  }
  const root = repoRoot();
  const queue = queueAt(file, root);
  const { text, entries } = readQueue(queue);
  const ref = `refs/heads/${BRANCH}`;
  if (git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], root, true) === null) {
    throw new CorrectFailure([`correct collect: no branch ${BRANCH} in this repository`]);
  }
  // A coarse lower bound for git; the exact cut is on each commit's own committer date (`%cs`).
  const after = Date.parse(`${since}T00:00:00Z`) / 1000 - MAX_ZONE_AHEAD_S;
  const log = git(
    [
      "-c",
      "log.showSignature=false",
      "log",
      ref,
      "--no-merges",
      "--reverse",
      `--since=@${String(Math.max(after, 0))}`,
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
        "--no-renames",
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
  const remote = git(["remote", "get-url", "origin"], root, true);
  const github = remote === null ? null : githubRepo(remote);
  const candidates = collectCorrections(parseCommitLog(log ?? ""), since, diffOf, github);
  const added = newCorrections(entries, candidates);
  append(queue, text, added);
  for (const entry of added) console.log(`+ ${entry.class} ${entry.source}`);
  const reverts = added.filter((entry) => entry.class === "revert").length;
  console.log(
    `correct collect: ${String(added.length)} entr${added.length === 1 ? "y" : "ies"} added to ${queue.shown} (${String(reverts)} revert, ${String(added.length - reverts)} workaround-comment), ${String(candidates.length - added.length)} already queued; ${BRANCH} since ${since}`,
  );
}

function report({ file }: { readonly file?: string | undefined }): void {
  for (const { class: name, count } of unenforcedClasses(readQueue(queueAt(file)).entries)) {
    console.log(`${name} ${String(count)}`);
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
