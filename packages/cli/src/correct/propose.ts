import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CorrectionProposalError,
  hasRuleTable,
  occurrencesText,
  parseCorrectionProposal,
  proposalQueueVerdict,
} from "@aletha/core";
import type { Correction, CorrectionProposal } from "@aletha/core";
import { committableFiles } from "./propose-copy.ts";
import { FORMAT_HINT, errorText, git } from "./propose-git.ts";
import { bundleFileProblems, checkFileProblems, lookupPath } from "./propose-paths.ts";
import { proveCheck } from "./propose-prove.ts";
import type { Proof } from "./propose-prove.ts";
import { citePullRequest } from "./propose-pull.ts";
import { guardSignals, removeDirs } from "./propose-run.ts";
import { CorrectFailure, queueAt, readQueue, repoRoot } from "./queue.ts";

/** Reads and validates the proposal file `file` (relative to the working directory). */
function readProposal(file: string): CorrectionProposal {
  let text: string;
  try {
    text = readFileSync(resolve(file), "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    throw new CorrectFailure([
      `correct propose: cannot read ${file}: ${missing ? "no such file" : errorText(error)}`,
    ]);
  }
  let input: unknown;
  try {
    input = JSON.parse(text) as unknown;
  } catch (error) {
    throw new CorrectFailure([`correct propose: ${file} is not valid JSON (${errorText(error)})`]);
  }
  try {
    return parseCorrectionProposal(input);
  } catch (error) {
    if (!(error instanceof CorrectionProposalError)) throw error;
    throw new CorrectFailure([
      `correct propose: ${file} is invalid; check not run`,
      ...error.issues.map(({ key, message }) => `  ${key}: ${message}`),
      `fix: correct each named key; the format is in ${FORMAT_HINT}`,
    ]);
  }
}

/** The end of the refusal outside a git repository. */
const CITED_REPO = "run it in the repository whose history the proposal cites";

/** The queue entries: `--file` relative to the working directory, else the repo's queue; not in local mode. */
function queueEntries(file: string | undefined, root: string): Correction[] {
  const reader = { command: "correct propose", consequence: "check not run" };
  const notLocal = { command: "correct propose", reads: "a cited commit" };
  return readQueue(queueAt(file, root, notLocal), reader).entries;
}

/** Why `sha` cannot be the failing commit: not a commit here, HEAD itself, or not before HEAD. */
function commitProblems(root: string, sha: string): string[] {
  const at = "failsAt.commit";
  const commit = git(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`], root);
  if (commit.status !== 0) return [`${at}: ${sha} is not a commit of this repository`];
  const peeled = commit.stdout.trim();
  if (peeled !== sha) {
    // An annotated tag peels to its commit; the proposal must name the commit itself.
    return [`${at}: ${sha} is not a commit but an object pointing to commit ${peeled}; cite that`];
  }
  const head = git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], root);
  if (head.status !== 0) return [`${at}: this repository has no HEAD commit`];
  if (head.stdout.trim() === sha) {
    return [`${at}: ${sha} is HEAD itself, not a strict ancestor of HEAD`];
  }
  const ancestor = git(["merge-base", "--is-ancestor", sha, "HEAD"], root);
  if (ancestor.status === 0) return [];
  if (ancestor.status === 1) return [`${at}: ${sha} is not a strict ancestor of HEAD`];
  throw new CorrectFailure([
    `correct propose: \`git merge-base --is-ancestor ${sha} HEAD\` failed: ${ancestor.stderr.trim()}`,
  ]);
}

export interface ProposeOptions {
  readonly file?: string | undefined;
  /** Seconds each command may run, as commander passes it (default `DEFAULT_TIMEOUT`). */
  readonly timeout?: string | undefined;
  readonly transcripts?: string | undefined;
  /** `false` with `--no-run`: validate only. */
  readonly run?: boolean | undefined;
}

/** Seconds `setup` and the check may each run by default. */
export const DEFAULT_TIMEOUT = "600";
/** The longest `--timeout`: a day. */
const MAX_TIMEOUT = 86_400;

/** `--timeout` as a number of seconds; refuses anything but a whole number from 1 to a day. */
function parseTimeout(text: string | undefined): number {
  const value = text ?? DEFAULT_TIMEOUT;
  const seconds = /^[1-9][0-9]*$/.test(value) ? Number(value) : NaN;
  if (seconds <= MAX_TIMEOUT) return seconds;
  throw new CorrectFailure([
    `correct propose: --timeout ${value}: must be a whole number of seconds from 1 to ${String(MAX_TIMEOUT)}`,
  ]);
}

const TABLE_NEXT =
  "next: once the check is in and the class's entries name it as their rule, `aletha correct table --write` gives the class its row in the enforcement table of AGENTS.md";

/** Whether the `AGENTS.md` at `root` has the block `correct table` keeps. */
function holdsTable(root: string): boolean {
  const path = join(root, "AGENTS.md");
  return lookupPath(path, statSync)?.isFile() === true && hasRuleTable(readFileSync(path, "utf8"));
}

/** The `--transcripts` directory, made if missing; null without the option. */
function transcriptsDir(dir: string | undefined): string | null {
  if (dir === undefined) return null;
  const path = resolve(dir);
  const refuse = (why: string) =>
    new CorrectFailure([`correct propose: --transcripts ${dir}: ${why}`]);
  try {
    if (statSync(path).isDirectory()) return path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw refuse(errorText(error));
    try {
      mkdirSync(path, { recursive: true });
      return path;
    } catch (made) {
      throw refuse(errorText(made));
    }
  }
  throw refuse("not a directory");
}

/** Validates the proposal `file` against the queue, the history and the working tree; prints. */
async function propose(file: string, options: ProposeOptions): Promise<void> {
  const timeout = parseTimeout(options.timeout);
  if (options.run === false && options.transcripts !== undefined) {
    throw new CorrectFailure([
      "correct propose: --transcripts needs a run; drop --no-run or --transcripts",
    ]);
  }
  // The proposal first, so schema problems show outside a repository too.
  const proposal = readProposal(file);
  const root = repoRoot("correct propose", CITED_REPO);
  const verdict = proposalQueueVerdict(proposal, queueEntries(options.file, root));
  const committable = options.run === false ? null : committableFiles(root);
  const { pullRequest } = proposal.failsAt;
  const problems = [
    ...verdict.problems,
    ...(pullRequest === undefined
      ? commitProblems(root, proposal.failsAt.commit)
      : bundleFileProblems(root, pullRequest.bundle, committable)),
    ...checkFileProblems(root, proposal.check.files, committable),
  ];
  if (problems.length > 0) {
    throw new CorrectFailure([
      `correct propose: ${file}: ${proposal.class} refused; check not run`,
      ...problems.map((problem) => `  ${problem}`),
      `fix: correct the proposal or the queue; the rules are in ${FORMAT_HINT}`,
    ]);
  }
  const transcripts = committable === null ? null : transcriptsDir(options.transcripts);
  const cites = `correct propose: ${proposal.class}: ${occurrencesText(verdict.occurrences)}; cites ${proposal.failsAt.commit}`;
  await citeAndProve({ root, file, proposal, committable, timeout, transcripts }, cites);
}

/** A validated proposal, its proof's settings, and the files of a run (null with `--no-run`). */
interface Validated extends Omit<Proof, "committable" | "gitDir"> {
  readonly committable: ReadonlySet<string> | null;
}

/**
 * Prints what the proposal cites (`cites`, then where the commit is), reading a pull request's
 * bundle into a temporary repository first, then proves the check unless `--no-run`. The signal
 * handlers are in place before the first temp directory exists; every way out removes them all.
 * Every process run in between is awaited, so a signal that arrives while one runs ends `propose`
 * by it even when `propose` would then end without a check run (#417). An ancestor of `HEAD`
 * under `--no-run` needs no temp directory, so no handlers either.
 */
async function citeAndProve(validated: Validated, cites: string): Promise<void> {
  const { root, file, proposal, committable } = validated;
  const { pullRequest } = proposal.failsAt;
  if (pullRequest === undefined && committable === null) {
    console.log(`${cites}, an ancestor of HEAD\ncheck not run (--no-run)`);
    return;
  }
  const { guard, release } = guardSignals();
  try {
    const citation =
      pullRequest === undefined
        ? { gitDir: null, lines: ["an ancestor of HEAD"] }
        : await citePullRequest({ root, file, proposal, pullRequest }, guard);
    const [where = "", ...compare] = citation.lines;
    console.log([`${cites}, ${where}`, ...compare].join("\n"));
    if (committable === null) {
      console.log("check not run (--no-run)");
      return;
    }
    await proveCheck({ ...validated, committable, gitDir: citation.gitDir }, guard);
    if (holdsTable(root)) console.log(TABLE_NEXT);
  } finally {
    removeDirs(guard.dirs);
    release();
  }
}

/**
 * `aletha correct propose <file> [--file <queue>] [--timeout <s>] [--transcripts <dir>]
 * [--no-run]`: validates a class proposal, then runs its check in temporary copies of the cited
 * commit and of the working tree; prints a refusal to stderr and returns the exit code.
 */
export async function runPropose(file: string, options: ProposeOptions): Promise<number> {
  try {
    await propose(file, options);
    return 0;
  } catch (error) {
    if (!(error instanceof CorrectFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
