// Reading the audit log from local git objects, offline (docs/architecture/factory.md).
import { AUDIT_BRANCH, AuditLogError, auditCsv, auditText, parseAuditLog } from "@aletha/core";
import type { AuditEntry, AutomationName } from "@aletha/core";
import { FactoryFailure, gitOut, gitRun } from "./config.ts";
import type { FactoryContext } from "./config.ts";

const TRACKING = `refs/remotes/origin/${AUDIT_BRANCH}`;
const MONTH_FILE = /^audit\/\d{4}-\d{2}\.jsonl$/;

export const LOG_FORMATS = ["text", "csv"] as const;

export interface LogOptions {
  readonly since?: string | undefined;
  readonly automation?: AutomationName | undefined;
  readonly format: (typeof LOG_FORMATS)[number];
}

type Place = Pick<FactoryContext, "cwd" | "env">;

function entriesOf(file: string, text: string): AuditEntry[] {
  try {
    return parseAuditLog(text);
  } catch (error) {
    if (!(error instanceof AuditLogError)) throw error;
    throw new AuditLogError(error.issues.map((issue) => `${file}: ${issue}`));
  }
}

/**
 * The whole log as it was last fetched: `origin/aletha/audit`, else a local `aletha/audit`, oldest
 * month first. Refused when neither is there, naming the fetch, and when a line is invalid.
 */
export function readAuditLog({ cwd, env }: Place): AuditEntry[] {
  const ref = [TRACKING, `refs/heads/${AUDIT_BRANCH}`].find(
    (name) => gitRun(["rev-parse", "--verify", "--quiet", `${name}^{commit}`], cwd, env).ok,
  );
  if (ref === undefined) {
    throw new FactoryFailure(
      `factory: no branch ${AUDIT_BRANCH} in this clone: it was not fetched, or nothing was recorded yet`,
      `fix: git fetch origin ${AUDIT_BRANCH}:${TRACKING}`,
    );
  }
  const listed = gitOut(["ls-tree", "-r", "-z", "--name-only", "--full-tree", ref], cwd, env);
  const files = listed.split("\0").filter((path) => MONTH_FILE.test(path));
  return files
    .sort()
    .flatMap((file) => entriesOf(file, gitOut(["cat-file", "blob", `${ref}:${file}`], cwd, env)));
}

/** Prints the entries from the UTC day `since` on, of one automation when it is named. */
export function runLog(options: LogOptions, context: FactoryContext): number {
  const { since = "", automation, format } = options;
  const entries = readAuditLog(context).filter(
    (entry) =>
      entry.at.slice(0, 10) >= since &&
      (automation === undefined || entry.automation === automation),
  );
  const text = format === "csv" ? auditCsv(entries) : auditText(entries);
  context.log(text === "" ? "no entries" : text.trimEnd());
  return 0;
}
