// What `aletha factory merge` gathers before it decides about one pull request
// (docs/architecture/factory.md, "The merge command").
import { mergeDecision } from "@aletha/core";
import type { AuditEntry, Automations, MergeDecision, Policy, PullState } from "@aletha/core";
import type { AuditTarget } from "./audit.ts";
import type { LevelRead } from "./judged-level.ts";
import { changedFiles, readPull } from "./remote.ts";

/** What every pull request of a run is judged by: the default branch's files and the level. */
export interface Rules {
  readonly policy: Policy;
  readonly automations: Automations | null;
  readonly read: LevelRead;
  /** The open issue of the watch, null for none. */
  readonly demotionIssue: number | "unread" | null;
  readonly on: string;
}

export interface JudgedPull {
  readonly pull: PullState;
  readonly branch: string;
  /** The default branch's tip the files were compared with. */
  readonly tip: string;
  readonly decision: MergeDecision;
}

export async function judgePull(
  target: AuditTarget,
  { read, ...rules }: Rules,
  number: number,
): Promise<JudgedPull> {
  const { pull, branch, tip } = await readPull(target, number);
  // Another base or a fork is refused by itself; nobody has to compare its files.
  const own = pull.base === branch && !pull.crossRepository;
  const files = own ? await changedFiles(target, tip, pull) : [];
  const decision = mergeDecision({
    ...rules,
    level: read.level,
    pull,
    files,
    defaultBranch: branch,
    required: read.snapshot?.requiredChecks,
  });
  return { pull, branch, tip, decision };
}

/**
 * The line that armed `number`, when this automation did and nobody disarmed it since; null else. An
 * `intended` line without an outcome counts: the arming may have happened.
 */
export function ownArming(log: readonly AuditEntry[], number: number): AuditEntry | null {
  const subject = `#${String(number)}`;
  const last = log
    .filter(
      (entry) =>
        entry.subject === subject &&
        (entry.action === "arm" || (entry.action === "disarm" && entry.outcome === "done")),
    )
    .at(-1);
  return last?.action === "arm" && last.outcome !== "failed" ? last : null;
}
