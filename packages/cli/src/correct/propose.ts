import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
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

/** Where a refusal points for the proposal format and the checks. */
const FORMAT_HINT = 'docs/architecture.md, "Correction loop"';

/** A refusal: its lines go to stderr and the command exits 1. */
class ProposeRefusal extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

interface GitResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a read-only git command in `cwd`; the caller judges the exit code. */
function git(args: readonly string[], cwd: string): GitResult {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) {
    throw new ProposeRefusal([`correct propose: cannot run git: ${result.error.message}`]);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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

/** One problem per `check.files` entry that is not a distinct regular file of the working tree. */
function checkFileProblems(root: string, files: readonly string[]): string[] {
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
    return problem === null ? [] : [`${at} ${problem}`];
  });
}

export interface ProposeOptions {
  readonly file?: string | undefined;
}

/** Validates the proposal `file` against the queue, the history and the working tree; prints. */
function propose(file: string, options: ProposeOptions): void {
  // The proposal first, so schema problems show outside a repository too.
  const proposal = readProposal(file);
  const root = repoRoot();
  const verdict = proposalQueueVerdict(proposal, readQueue(options.file, root));
  const problems = [
    ...verdict.problems,
    ...commitProblems(root, proposal.failsAt.commit),
    ...checkFileProblems(root, proposal.check.files),
  ];
  if (problems.length > 0) {
    throw new ProposeRefusal([
      `correct propose: ${file}: ${proposal.class} refused; check not run`,
      ...problems.map((problem) => `  ${problem}`),
      `fix: correct the proposal or the queue; the rules are in ${FORMAT_HINT}`,
    ]);
  }
  console.log(
    `correct propose: ${proposal.class}: ${occurrencesText(verdict.occurrences)}; fails at ${proposal.failsAt.commit}, an ancestor of HEAD; check not run yet`,
  );
}

/**
 * `trellis correct propose <file> [--file <queue>]`: validates a class proposal without running
 * its check and without writing anything; prints a refusal to stderr and returns the exit code.
 */
export function runPropose(file: string, options: ProposeOptions): number {
  try {
    propose(file, options);
    return 0;
  } catch (error) {
    if (!(error instanceof ProposeRefusal)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
