import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import {
  CORRECTIONS_PATH,
  CorrectionError,
  CorrectionProposalError,
  formatCorrectionIssue,
  occurrencesText,
  parseCorrectionProposal,
  parseCorrectionQueue,
  proposalQueueVerdict,
} from "@trellis/core";
import type { Correction, CorrectionProposal } from "@trellis/core";
import { committableFiles } from "./propose-copy.ts";
import { ProposeRefusal, errorText, git } from "./propose-git.ts";
import { proveCheck } from "./propose-prove.ts";

/** Where a refusal points for the proposal format and the checks. */
const FORMAT_HINT = 'docs/architecture.md, "Correction loop"';

/** Reads and validates the proposal file `file` (relative to the working directory). */
function readProposal(file: string): CorrectionProposal {
  let text: string;
  try {
    text = readFileSync(resolve(file), "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    throw new ProposeRefusal([
      `correct propose: cannot read ${file}: ${missing ? "no such file" : errorText(error)}`,
    ]);
  }
  let input: unknown;
  try {
    input = JSON.parse(text) as unknown;
  } catch (error) {
    throw new ProposeRefusal([`correct propose: ${file} is not valid JSON (${errorText(error)})`]);
  }
  try {
    return parseCorrectionProposal(input);
  } catch (error) {
    if (!(error instanceof CorrectionProposalError)) throw error;
    throw new ProposeRefusal([
      `correct propose: ${file} is invalid; check not run`,
      ...error.issues.map(({ key, message }) => `  ${key}: ${message}`),
      `fix: correct each named key; the format is in ${FORMAT_HINT}`,
    ]);
  }
}

/** Root of the git repository of the working directory. */
function repoRoot(): string {
  const result = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (result.status !== 0) {
    throw new ProposeRefusal([
      "correct propose: not inside a git repository; run it in the repository whose history the proposal cites",
    ]);
  }
  return result.stdout.trim();
}

/** The queue entries: `--file` relative to the working directory, else the repo's queue. */
function readQueue(file: string | undefined, root: string): Correction[] {
  const shown = file ?? CORRECTIONS_PATH;
  const path = file === undefined ? join(root, CORRECTIONS_PATH) : resolve(file);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ProposeRefusal([`correct propose: cannot read ${shown}: ${errorText(error)}`]);
  }
  try {
    return parseCorrectionQueue(text);
  } catch (error) {
    if (!(error instanceof CorrectionError)) throw error;
    throw new ProposeRefusal([
      `correct propose: ${shown} is invalid; check not run`,
      ...error.issues.map(({ line, key, message }) =>
        line === null
          ? `  ${formatCorrectionIssue({ line, key, message })}`
          : `  ${shown}:${String(line)}: ${formatCorrectionIssue({ line: null, key, message })}`,
      ),
      "fix: correct each named line; the line format is in the `correct` skill",
    ]);
  }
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
  throw new ProposeRefusal([
    `correct propose: \`git merge-base --is-ancestor ${sha} HEAD\` failed: ${ancestor.stderr.trim()}`,
  ]);
}

/** Why the path text `path` cannot name a file of the working tree, before looking at the disk. */
function pathShapeProblem(path: string): string | null {
  if (isAbsolute(path) || posix.isAbsolute(path)) {
    return "is absolute; name it relative to the repository root";
  }
  const normal = posix.normalize(path);
  if (normal === ".." || normal.startsWith("../")) return "leaves the repository";
  // Any `.git` segment, in any case (a case-insensitive file system finds `.GIT` too).
  if (normal.split("/").some((segment) => segment.toLowerCase() === ".git")) {
    return "is inside a .git directory, not the working tree";
  }
  return null;
}

const NOT_A_FILE = "is not a regular file in the working tree";

/**
 * Why the normalized repo-relative `path` is not a regular file inside the repository, reached
 * by exactly this path: no symlink on the way (it could lead out of the tree or into `.git`) and
 * the case as on disk.
 */
function fileProblem(root: string, path: string): string | null {
  const full = join(root, path);
  let real: string;
  try {
    if (!lstatSync(full).isFile()) return NOT_A_FILE;
    real = realpathSync.native(full);
  } catch {
    return NOT_A_FILE;
  }
  const realRoot = realpathSync.native(root);
  const rel = relative(realRoot, real);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return "leaves the repository";
  if (real !== join(realRoot, path)) {
    return `is reached through a symlink or in another case than on disk (${rel.split(sep).join("/")})`;
  }
  return null;
}

/**
 * One problem per `check.files` entry that is not a distinct regular file of the working tree, or,
 * given the files git would commit (`committable`), one git ignores: the PR would not ship it.
 */
function checkFileProblems(
  root: string,
  files: readonly string[],
  committable: ReadonlySet<string> | null,
): string[] {
  const first = new Map<string, number>();
  return files.flatMap((path, index) => {
    const at = `check.files.${String(index)}: ${path}`;
    const shape = pathShapeProblem(path);
    if (shape !== null) return [`${at} ${shape}`];
    const normal = posix.normalize(path);
    const earlier = first.get(normal);
    if (earlier !== undefined) return [`${at} names the file of check.files.${String(earlier)}`];
    first.set(normal, index);
    const problem = fileProblem(root, normal);
    if (problem !== null) return [`${at} ${problem}`];
    if (committable?.has(normal) === false) {
      return [`${at} is ignored by git; the pull request would not ship it`];
    }
    return [];
  });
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
  throw new ProposeRefusal([
    `correct propose: --timeout ${value}: must be a whole number of seconds from 1 to ${String(MAX_TIMEOUT)}`,
  ]);
}

/** The `--transcripts` directory, made if missing; null without the option. */
function transcriptsDir(dir: string | undefined): string | null {
  if (dir === undefined) return null;
  const path = resolve(dir);
  const refuse = (why: string) =>
    new ProposeRefusal([`correct propose: --transcripts ${dir}: ${why}`]);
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
    throw new ProposeRefusal([
      "correct propose: --transcripts needs a run; drop --no-run or --transcripts",
    ]);
  }
  // The proposal first, so schema problems show outside a repository too.
  const proposal = readProposal(file);
  const root = repoRoot();
  const verdict = proposalQueueVerdict(proposal, readQueue(options.file, root));
  const committable = options.run === false ? null : committableFiles(root);
  const problems = [
    ...verdict.problems,
    ...commitProblems(root, proposal.failsAt.commit),
    ...checkFileProblems(root, proposal.check.files, committable),
  ];
  if (problems.length > 0) {
    throw new ProposeRefusal([
      `correct propose: ${file}: ${proposal.class} refused; check not run`,
      ...problems.map((problem) => `  ${problem}`),
      `fix: correct the proposal or the queue; the rules are in ${FORMAT_HINT}`,
    ]);
  }
  const transcripts = committable === null ? null : transcriptsDir(options.transcripts);
  console.log(
    `correct propose: ${proposal.class}: ${occurrencesText(verdict.occurrences)}; cites ${proposal.failsAt.commit}, an ancestor of HEAD`,
  );
  if (committable === null) {
    console.log("check not run (--no-run)");
    return;
  }
  await proveCheck({ root, file, proposal, committable, timeout, transcripts });
}

/**
 * `trellis correct propose <file> [--file <queue>] [--timeout <s>] [--transcripts <dir>]
 * [--no-run]`: validates a class proposal, then runs its check in temporary copies of the cited
 * commit and of the working tree; prints a refusal to stderr and returns the exit code.
 */
export async function runPropose(file: string, options: ProposeOptions): Promise<number> {
  try {
    await propose(file, options);
    return 0;
  } catch (error) {
    if (!(error instanceof ProposeRefusal)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
