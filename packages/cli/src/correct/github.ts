// The `--github <snapshot>` input of `trellis correct collect`: reads the snapshot of `correct
// fetch` and the agent branch prefix of the policy, and checks both before git history is read.
// Offline; refusals are returned as lines, so `correct.ts` decides how to fail.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CorrectionSnapshotError,
  parseCorrectionSnapshot,
  snapshotCorrections,
} from "@trellis/core";
import type { Correction, CorrectionSnapshot } from "@trellis/core";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";

const COMMAND = "correct collect";

/** A GitHub repository, as `githubRepo` reads it from the `origin` remote URL. */
export interface OriginRepo {
  readonly owner: string;
  readonly repo: string;
}

/** The checked snapshot: the line output starts with and its queue entries since the date. */
export interface GithubSignals {
  readonly line: string;
  readonly entries: readonly Correction[];
}

/** A refusal: its lines go to stderr; nothing has been written. */
export interface GithubRefusal {
  readonly refusal: readonly string[];
}

class Refusal extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

/** The snapshot `file` (from the cwd) checked by `parseCorrectionSnapshot`. */
function readSnapshot(file: string, since: string): CorrectionSnapshot {
  let text: string;
  try {
    text = readFileSync(resolve(file), "utf8");
  } catch (error) {
    const reason =
      (error as NodeJS.ErrnoException).code === "ENOENT" ? "no such file" : String(error);
    throw new Refusal([
      `${COMMAND}: cannot read --github ${file}: ${reason}; nothing written`,
      `fix: write it with \`trellis correct fetch --since ${since} --out ${file}\``,
    ]);
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    throw new Refusal([
      `${COMMAND}: --github ${file} is not JSON: ${String(error)}; nothing written`,
      `fix: write it again with \`trellis correct fetch --since ${since} --out ${file}\``,
    ]);
  }
  try {
    return parseCorrectionSnapshot(input);
  } catch (error) {
    if (!(error instanceof CorrectionSnapshotError)) throw error;
    throw new Refusal([
      `${COMMAND}: --github ${file} is not a valid snapshot; nothing written:`,
      ...error.issues.map((issue) => `  ${issue}`),
      `fix: write it again with \`trellis correct fetch --since ${since} --out ${file}\``,
    ]);
  }
}

/**
 * The line naming `snapshot`; refuses one of another repository than `origin` (compared
 * case-insensitively, as GitHub does) and a `since` before the snapshot's, which would take
 * signals the snapshot never held as collected. Without a GitHub `origin` the line says so.
 */
function checkSnapshot(snapshot: CorrectionSnapshot, since: string, origin: OriginRepo | null) {
  const line = `github snapshot: ${snapshot.repo} from ${snapshot.since}, fetched ${snapshot.fetchedAt}`;
  if (origin !== null) {
    const name = `${origin.owner}/${origin.repo}`;
    if (name.toLowerCase() !== snapshot.repo.toLowerCase()) {
      throw new Refusal([
        `${COMMAND}: the snapshot is of ${snapshot.repo}, but the origin remote is ${name}; nothing written`,
        `fix: fetch one of this repository with \`trellis correct fetch --since ${since}\``,
      ]);
    }
  }
  if (since < snapshot.since) {
    throw new Refusal([
      `${COMMAND}: --since ${since} is before the snapshot's since ${snapshot.since}; it holds no signals from before then; nothing written`,
      `fix: collect --since ${snapshot.since} or later, or fetch again with \`trellis correct fetch --since ${since}\``,
    ]);
  }
  return origin === null ? `${line}; not compared: no GitHub origin remote` : line;
}

/** `branchPrefix` of the policy at the repository `root`: what marks an agent's pull request. */
function agentBranchPrefix(root: string): string {
  const path = join(root, DEFAULT_POLICY_PATH);
  const result = existsSync(path) ? readPolicyFile(path) : { problems: ["no such file"] as const };
  if ("policy" in result) return result.policy.branchPrefix;
  throw new Refusal([
    `${COMMAND}: agent pull requests are those on branchPrefix of ${DEFAULT_POLICY_PATH}, which cannot be used; nothing written:`,
    ...result.problems.map((problem) => `  ${problem}`),
    "fix: write a valid policy, then check it from the repo root: trellis policy check",
  ]);
}

/**
 * Reads the `--github` snapshot `file` and the policy of `root` and returns the snapshot's queue
 * entries since `since`, or the refusal lines for a missing, unreadable, non-JSON or invalid
 * snapshot (with each key path), one of another repository than `origin`, a `since` before the
 * snapshot's, and a missing or invalid policy.
 */
export function readGithubSignals(
  file: string,
  since: string,
  root: string,
  origin: OriginRepo | null,
): GithubSignals | GithubRefusal {
  try {
    const snapshot = readSnapshot(file, since);
    const line = checkSnapshot(snapshot, since, origin);
    const entries = snapshotCorrections(snapshot, since, agentBranchPrefix(root));
    return { line, entries };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { refusal: error.lines };
  }
}
