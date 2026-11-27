import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CorrectionProposal } from "@aletha/core";
import {
  copyWorkingTree,
  extractCommit,
  makeCopyRoot,
  overlayCheckFiles,
  placementProblems,
} from "./propose-copy.ts";
import { bareGit, groupGit } from "./propose-git.ts";
import { checkEnvironment, runInCopy } from "./propose-run.ts";
import type { Guard, RunLimits } from "./propose-run.ts";
import { CorrectFailure } from "./queue.ts";
import { checkProblem, setupProblem, tail, transcript } from "./propose-verdict.ts";
import type { Problem, Run, Side } from "./propose-verdict.ts";

/** The transcript of each side under `--transcripts`: its copy's directory name plus `.txt`. */
const TRANSCRIPT_NAMES = ["fails-at.txt", "working-tree.txt"];

/** What the proof of a validated proposal needs. */
export interface Proof {
  readonly root: string;
  /** The proposal file as given, for the refusal's first line. */
  readonly file: string;
  readonly proposal: CorrectionProposal;
  /** The working tree's files git would commit: the copy of the working tree. */
  readonly committable: ReadonlySet<string>;
  readonly timeout: number;
  /** Where the transcripts go, or null. */
  readonly transcripts: string | null;
  /**
   * The temporary bare repository a pull request's bundle was read into, which holds the cited
   * commit; null when it is an ancestor of `HEAD` in the repository at `root`.
   */
  readonly gitDir: string | null;
}

/** A side of the proof with its copy and its transcript's file name. */
interface SideCopy extends Side {
  readonly dir: string;
  readonly transcriptName: string;
}

/** How the runs of one proof happen: the signal guard to report to, the budget, the environment. */
interface Runner {
  readonly guard: Guard;
  readonly limits: RunLimits;
}

/**
 * The two copies, filled: the cited commit with the check files overlaid, the working tree. Git
 * and `tar` run awaited in `guard.groups`, so a signal meanwhile ends `propose` (#417).
 */
async function makeCopies(proof: Proof, guard: Guard): Promise<[SideCopy, SideCopy]> {
  const { root, file, proposal } = proof;
  const { commit } = proposal.failsAt;
  const copyRoot = makeCopyRoot(guard);
  // The path the copy was made under, too, should a check print it (macOS's /var → /private/var).
  const given = guard.dirs.at(-1) ?? copyRoot;
  const side = (name: string, where: string, mustFail: boolean): SideCopy => ({
    where,
    mustFail,
    dir: join(copyRoot, name),
    masks: [
      [join(copyRoot, name), "<copy>"],
      [join(given, name), "<copy>"],
      [copyRoot, "<copy>/.."],
      [given, "<copy>/.."],
    ],
    transcriptName: `${name}.txt`,
  });
  const failsAt = side("fails-at", `at ${commit}`, true);
  const workingTree = side("working-tree", "on the working tree", false);
  const read = proof.gitDir === null ? groupGit(root, guard) : bareGit(proof.gitDir, guard);
  await extractCommit(read, commit, { copyRoot, dest: failsAt.dir }, guard);
  const placement = placementProblems(failsAt.dir, proposal.check.files);
  if (placement.length > 0) {
    throw new CorrectFailure([
      `correct propose: ${file}: ${proposal.class} refused; check not run`,
      ...placement.map((problem) => `  ${problem}`),
      `fix: give the file another path: at ${commit} its path must not be a directory or pass through a symlink or a file`,
    ]);
  }
  overlayCheckFiles(root, failsAt.dir, proposal.check.files);
  copyWorkingTree(root, proof.committable, workingTree.dir);
  return [failsAt, workingTree];
}

/** Runs setup (when set) and the check in `side`'s copy; stops at the first problem. */
async function runSide(
  proof: Proof,
  side: SideCopy,
  { guard, limits }: Runner,
): Promise<{ runs: Run[]; problem: Problem | null }> {
  const { check } = proof.proposal;
  const runs: Run[] = [];
  if (check.setup !== null) {
    const setup: Run = {
      name: "setup",
      command: check.setup,
      result: await runInCopy(check.setup, side.dir, limits, guard),
    };
    runs.push(setup);
    const problem = setupProblem(setup, side, proof.timeout);
    if (problem !== null) return { runs, problem };
  }
  const run: Run = {
    name: "the check",
    command: check.command,
    result: await runInCopy(check.command, side.dir, limits, guard),
  };
  runs.push(run);
  return { runs, problem: checkProblem(run, side, proof.timeout) };
}

/** Proves `side`: prints its line, or refuses with the last run's tail. Writes its transcript. */
async function proveSide(proof: Proof, side: SideCopy, runner: Runner): Promise<void> {
  const { runs, problem } = await runSide(proof, side, runner);
  if (proof.transcripts !== null) {
    writeFileSync(
      join(proof.transcripts, side.transcriptName),
      transcript(runs, side, proof.timeout),
    );
  }
  const last = runs.at(-1);
  if (problem === null || last === undefined) {
    const code = String(last?.result.code);
    console.log(
      side.mustFail ? `fails ${side.where}: exit ${code}` : `passes ${side.where}: exit 0`,
    );
    return;
  }
  throw new CorrectFailure([
    `correct propose: ${proof.file}: ${proof.proposal.class} refused: ${problem.message}`,
    ...tail(last, side),
    problem.fix,
  ]);
}

/**
 * Runs the check of a validated proposal: it must exit non-zero in a copy of the cited commit
 * (check files overlaid) and 0 in a copy of the working tree. Both copies live in one temp
 * directory in `guard`'s keeping: the caller installed the signal handlers before and removes
 * `guard.dirs` on every way out.
 */
export async function proveCheck(proof: Proof, guard: Guard): Promise<void> {
  // A side this run never reaches must not leave an earlier run's transcript behind.
  for (const name of TRANSCRIPT_NAMES) {
    if (proof.transcripts !== null) rmSync(join(proof.transcripts, name), { force: true });
  }
  const limits = { timeoutSeconds: proof.timeout, env: checkEnvironment(process.env, proof.root) };
  for (const side of await makeCopies(proof, guard))
    await proveSide(proof, side, { guard, limits });
  console.log(`correct propose: ${proof.proposal.class}: valid`);
}
