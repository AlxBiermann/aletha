import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  CORRECTIONS_PATH,
  CorrectionError,
  DISMISSED,
  EVIDENCE_ROOTS,
  GITHUB_SIGNAL_PREFIXES,
  SCREENING_CALIBRATION,
  SIGNAL_PREFIXES,
  UNCLASSIFIED,
  awaitingTriage,
  collectCorrections,
  collectCorrectionsWithUntagged,
  formatCorrectionIssue,
  githubRepo,
  isIsoDate,
  newCorrections,
  parseCommitLog,
  parseCorrection,
  parseReviewAdditions,
  reviewRecordGlobs,
  serializeCorrection,
  unenforcedClasses,
} from "@aletha/core";
import type {
  AddedReview,
  CollectResult,
  CollectScope,
  CollectedCommit,
  CommitHistory,
  Correction,
  ScreeningAct,
  ScreeningCalibration,
} from "@aletha/core";
import { readGithubSignals } from "./github.ts";
import type { GithubSignals, OriginRepo } from "./github.ts";
import { lookupPath } from "./propose-paths.ts";
import {
  CorrectFailure,
  TRIAGE_GUIDE,
  publishQueue,
  queueAt,
  readQueue,
  repoRoot,
  runGit,
} from "./queue.ts";
import type { Queue } from "./queue.ts";
import { screeningPolicy } from "./screen-access.ts";
import { screenSignals } from "./screen.ts";
import type { Screened } from "./screen.ts";

/** The branch whose history `collect` reads. */
const BRANCH = "main";

/** How `add`, `collect` and `report` name themselves when the queue is invalid. */
const WRITES = { command: "correct", consequence: "nothing written" };

/** Runs git in `cwd`; returns stdout, or `null` on a non-zero exit when `allowFailure` is set. */
function git(args: readonly string[], cwd: string, allowFailure = false): string | null {
  const result = runGit("correct", args, cwd);
  if (result.status === 0) return result.stdout;
  if (allowFailure) return null;
  throw new CorrectFailure([`correct: \`git ${args.join(" ")}\` failed: ${result.stderr.trim()}`]);
}

/** `path` relative to the repository `root` with `/` separators, or `null` when outside it. */
function repoRelative(root: string, path: string): string | null {
  // Git resolves the root's symlinks. Match it unless the queue directory is still missing.
  const dir = lookupPath<string>(dirname(path), realpathSync);
  const real = dir === null ? path : join(dir, basename(path));
  const rel = relative(root, real);
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? null : rel.split(sep).join("/");
}

/**
 * Appends `entries` to the queue whose text was `existing` when it was read; a queue that holds
 * another text by now, or a failed write, is a refusal.
 */
function append(queue: Queue, existing: string, entries: readonly Correction[]): void {
  const unchanged = () => {
    if (readQueue(queue, WRITES).text === existing) return;
    throw new CorrectFailure([
      `correct: ${queue.shown} changed while this command ran; nothing written`,
      "fix: run the command again",
    ]);
  };
  try {
    publishQueue(queue.path, existing, entries, unchanged);
  } catch (error) {
    if (error instanceof CorrectFailure) throw error;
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

/** The entry `add` appends: today's date and `rule: null`; refuses an invalid value. */
function newEntry(options: AddOptions): Correction {
  try {
    return parseCorrection({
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
}

/**
 * Refuses `entry` when a line of the queue `text` is already its line: appended, it would be a
 * duplicate, which every queue validator rejects (`parseCorrectionQueue` compares the raw lines).
 */
function refuseIdentical(queue: Queue, text: string, entry: Correction): void {
  const line = serializeCorrection(entry).slice(0, -1);
  const index = text.replace(/\r\n/g, "\n").split("\n").indexOf(line);
  if (index === -1) return;
  throw new CorrectFailure([
    `correct add: line ${String(index + 1)} of ${queue.shown} is already this entry; nothing written`,
  ]);
}

function add(options: AddOptions): void {
  const queue = queueAt(options.file);
  const { text } = readQueue(queue, WRITES);
  const entry = newEntry(options);
  refuseIdentical(queue, text, entry);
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

/** What one `collect` works on, checked before git history is read. */
interface Collecting {
  readonly root: string;
  readonly since: string;
  readonly queue: Queue;
  /** The queue as read: published over nothing else. */
  readonly text: string;
  readonly entries: readonly Correction[];
  readonly scope: CollectScope;
  readonly signals: GithubSignals | null;
}

/** The checked date, queue, origin and snapshot of `options`. */
function collecting({ since, file, github: snapshotFile }: CollectOptions): Collecting {
  if (!isIsoDate(since)) {
    throw new CorrectFailure([
      `correct collect: --since must be a YYYY-MM-DD date, got ${JSON.stringify(since)}`,
    ]);
  }
  const root = repoRoot("correct", "collect reads the history of a repository's main branch");
  const queue = queueAt(file, root, { command: "correct collect", reads: "committed history" });
  const { text, entries } = readQueue(queue, WRITES);
  const remote = git(["remote", "get-url", "origin"], root, true);
  const github = remote === null ? null : githubRepo(remote);
  // The snapshot and the policy are checked before git history is read.
  const signals = githubSignals(snapshotFile, since, root, github);
  // The queue itself holds the text of collected comments: scanning it would collect them again.
  const skipPaths = new Set([CORRECTIONS_PATH, repoRelative(root, queue.path) ?? CORRECTIONS_PATH]);
  return { root, since, queue, text, entries, scope: { github, skipPaths }, signals };
}

/** The signals of git history and of the snapshot, and what screening changes about them. */
interface Found extends Screened {
  readonly git: CollectResult;
  readonly github: readonly Correction[];
}

const UNSCREENED: Screened = { omissions: [], additions: [], notes: [] };
const UNCALIBRATED =
  "correct collect: screening not calibrated: the decision model is not asked, every signal is kept";

/**
 * Reads the signals and, when the trusted policy names a decision model this run can reach,
 * screens them. Without calibrated bands an answer could change nothing, so nothing is sent.
 */
async function find(run: Collecting, calibration: ScreeningCalibration): Promise<Found> {
  const { root, since, scope, entries, signals } = run;
  const github = signals?.entries ?? [];
  const policy = screeningPolicy(process.cwd(), process.env);
  if (policy === null || !calibration.calibrated) {
    const notes = policy === null ? [] : [UNCALIBRATED];
    return { git: collectFromHistory(root, since, scope), github, ...UNSCREENED, notes };
  }
  const { commits, history } = historyOf(root, scope);
  const { untagged, ...fromGit } = collectCorrectionsWithUntagged(commits, since, history, scope);
  const input = {
    queued: entries,
    signals: [...fromGit.entries, ...github],
    commits: untagged,
    pulls: signals?.pulls ?? [],
  };
  const asked = { cwd: root, env: process.env, policy, calibration };
  return { git: fromGit, github, ...(await screenSignals(input, asked)) };
}

async function collect(options: CollectOptions, calibration: ScreeningCalibration): Promise<void> {
  const run = collecting(options);
  const { queue, text, entries, since, signals } = run;
  const found = await find(run, calibration);
  for (const note of found.notes) console.error(note);
  const omitted = new Set(found.omissions.map(({ source }) => source));
  const kept = found.github.filter(({ source }) => !omitted.has(source));
  const candidates = [...found.git.entries, ...found.additions, ...kept];
  const added = newCorrections(entries, candidates);
  append(queue, text, added);
  const queued = candidates.length - added.length;
  const { omissions } = found;
  printCollected(queue, since, { signals, skipped: found.git.skipped, added, omissions, queued });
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
  const { commits, history } = historyOf(root, scope);
  return collectCorrections(commits, since, history, scope);
}

/** The commits of `main` in the repository at `root`, oldest first, and the reader of each. */
function historyOf(
  root: string,
  scope: CollectScope,
): { readonly commits: CollectedCommit[]; readonly history: CommitHistory } {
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
  return { commits, history: { diff: diffOf, addedReviews } };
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
  /** Review starts screening left out: neither added nor counted as queued. */
  readonly omissions: readonly ScreeningAct[];
  readonly queued: number;
}

/**
 * Prints the snapshot line (with `--github`), the `skipped …` lines, one `+ <class> <source>` line
 * per added entry, one `omitted …` line per review start left out and the summary line, which
 * counts the GitHub kinds only with `--github`.
 */
function printCollected(queue: Queue, since: string, collected: Collected): void {
  const { signals, skipped, added, omissions, queued } = collected;
  if (signals !== null) console.log(signals.line);
  for (const line of skipped) console.log(`skipped ${line}`);
  for (const entry of added) console.log(`+ ${entry.class} ${entry.source}`);
  for (const { source, probability } of omissions) {
    console.log(`omitted ${source} p=${String(probability)}: the model's clear no, not queued`);
  }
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

function report({ file }: { readonly file?: string | undefined }): void {
  const { entries } = readQueue(queueAt(file), WRITES);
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

/** Prints the refusal `error` and returns its exit code; any other error is rethrown. */
function refused(error: unknown): number {
  if (!(error instanceof CorrectFailure)) throw error;
  for (const line of error.lines) console.error(line);
  return 1;
}

/** Runs `correct add` or `report`; prints a refusal to stderr and returns the exit code. */
export function runCorrect(
  ...action:
    | [kind: "add", options: AddOptions]
    | [kind: "report", options: { readonly file?: string | undefined }]
): number {
  try {
    if (action[0] === "add") add(action[1]);
    else report(action[1]);
    return 0;
  } catch (error) {
    return refused(error);
  }
}

/**
 * Runs `correct collect`; prints a refusal to stderr and returns the exit code. `calibration` is
 * the shipped one except in a test.
 */
export async function runCollect(
  options: CollectOptions,
  calibration: ScreeningCalibration = SCREENING_CALIBRATION,
): Promise<number> {
  try {
    await collect(options, calibration);
    return 0;
  } catch (error) {
    return refused(error);
  }
}
