import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ReviewError,
  gitEnv,
  parseReviewRecord,
  printable,
  reviewRecordPath,
  reviewRequired,
} from "@aletha/core";
import type { ReviewRecord } from "@aletha/core";
import { Command } from "commander";
import {
  EvidenceFailure,
  branchChanges,
  judgeRoot,
  shownPath,
  ticketBranch,
} from "../evidence/index.ts";
import type { TicketRepo } from "../evidence/index.ts";

/** Never read a linked record or follow a directory link out of the state root. */
function recordText(state: string, path: string, shown: string): string | null {
  let file = state;
  try {
    const parts = path.split("/");
    for (const [i, part] of parts.entries()) {
      file = join(file, part);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return null;
      if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
        throw new EvidenceFailure(
          `${shown}: use a regular file under real directories, not ${printable(file)}`,
        );
      }
    }
    return readFileSync(file, "utf8");
  } catch (error) {
    if (error instanceof EvidenceFailure) throw error;
    if (!(error instanceof Error && "code" in error)) throw error;
    throw new EvidenceFailure(
      `${shown}: cannot read record (${String(error.code)}); check permissions`,
    );
  }
}

/** An optional record (task pr) must still be valid and current when present. */
export function readReview(
  { state, shownIn, issue }: TicketRepo,
  current: () => string,
): ReviewRecord | null {
  const path = reviewRecordPath(issue);
  const shown = printable(shownPath(path, shownIn));
  const text = recordText(state, path, shown);
  if (text === null) return null;
  let record: ReviewRecord;
  try {
    record = parseReviewRecord(JSON.parse(text), issue);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new EvidenceFailure(
        `${shown}: invalid JSON; write a JSON object following review-task`,
      );
    }
    if (!(error instanceof ReviewError)) throw error;
    throw new EvidenceFailure(
      error.issues
        .map((problem) => `${shown}: ${printable(problem)}; follow review-task`)
        .join("\n"),
    );
  }
  if (record.changedHash !== current()) {
    throw new EvidenceFailure(
      `${shown}: changedHash is stale; review the diff since the reviewed commit and record aletha review hash`,
    );
  }
  return record;
}

function review(action: "hash" | "check"): string {
  const env = process.env;
  const repo = ticketBranch(process.cwd(), env, action === "check" ? judgeRoot(env) : undefined);
  const { root, issue, base, branch, pattern, shownIn, inTreeTracker } = repo;
  if (action === "hash") {
    const changes = branchChanges(root, base, inTreeTracker);
    if (!changes.paths.length)
      throw new EvidenceFailure(`no changed file against ${base}; nothing to review`);
    return changes.key();
  }
  if (issue === null)
    return `review ok: not required (branch "${printable(branch)}" is not ${pattern})`;
  const changes = branchChanges(root, base, inTreeTracker);
  if (!reviewRequired(changes.paths))
    return "review ok: not required (no changed file except *.md)";
  const record = readReview({ ...repo, issue }, changes.key);
  if (record === null) {
    const path = printable(shownPath(reviewRecordPath(issue), shownIn));
    throw new EvidenceFailure(
      `${path} is missing; have a second agent review the diff using the review-task skill`,
    );
  }
  const n = record.findings.length;
  return `review ok: ${record.verdict} by ${printable(record.reviewer)}, ${String(n)} finding${n === 1 ? "" : "s"}, current`;
}

function run(action: "hash" | "check"): number {
  // As for receipt check, a hook's GIT_DIR or GIT_INDEX_FILE must not redirect the git calls.
  const kept = gitEnv(process.env);
  for (const name of Object.keys(process.env)) {
    if (!(name in kept)) Reflect.deleteProperty(process.env, name);
  }
  try {
    console.log(review(action));
    return 0;
  } catch (error) {
    if (!(error instanceof EvidenceFailure)) throw error;
    console.error(`review ${action}: ${error.message}`);
    return 1;
  }
}

export function reviewCommand(): Command {
  const group = new Command("review").description("independent review of the task branch");
  group
    .command("hash")
    .description("print the change key to record as changedHash")
    .action(() => {
      process.exitCode = run("hash");
    });
  group
    .command("check")
    .description("check the review record against the current change")
    .action(() => {
      process.exitCode = run("check");
    });
  return group;
}
