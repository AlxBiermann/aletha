import { z } from "zod";
import { AUTOMATION_NAMES } from "./automations.ts";
import { GithubResponseError } from "./github-snapshot-api.ts";
import { issueLines } from "./github-snapshot.ts";
import { formatCsv } from "./metrics.ts";

// The factory's audit log: one JSON line per action in `audit/<yyyy-mm>.jsonl` on the branch
// `aletha/audit` (docs/architecture/factory.md, "The audit log"). Pure: the caller reads and
// writes the files.

export const AUDIT_BRANCH = "aletha/audit";

/** What the factory can do. A new action is one more entry here. */
export const AUDIT_ACTIONS = [
  "merge",
  "arm",
  "disarm",
  "notify",
  "revert",
  "open-pr",
  "agent-run",
  "refuse",
] as const;

const REASON_MAX = 300;

/** One line of printable text: no control, format or separator character of any script. */
export const oneLineSchema = z
  .string()
  .max(REASON_MAX)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u, "expected one line without control characters");
export const commitSchema = z.string().regex(/^[0-9a-f]{40}$/, "expected a full commit id");
export const subjectSchema = z
  .string()
  .regex(/^(?:#[1-9][0-9]*|[0-9a-f]{40})$/, "expected #<number> or a full commit id");
export const runSchema = z
  .string()
  .regex(/^(?:local|[1-9][0-9]*\.[1-9][0-9]*)$/, "expected <run id>.<attempt> or local");
export const tokenCountSchema = z.int().nonnegative();

const entrySchema = z
  .strictObject({
    schema: z.literal(1),
    /** When the line was written: an ISO 8601 date-time in UTC. */
    at: z.iso.datetime(),
    run: runSchema,
    automation: z.enum(AUTOMATION_NAMES),
    action: z.enum(AUDIT_ACTIONS),
    /** The pull request, issue or commit acted on. */
    subject: subjectSchema,
    /** The commit the action was judged on; null when there is none. */
    head: commitSchema.nullable(),
    /** The maturity level in force; null when none was evaluated. */
    level: z.int().min(0).max(4).nullable(),
    policy: z.string().regex(/^[0-9a-f]{64}$/, "expected a sha256"),
    outcome: z.enum(["intended", "done", "failed"]),
    reason: oneLineSchema,
    /** What an agent run used; absent when it was not measured. */
    tokens: tokenCountSchema.optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.tokens === undefined) return;
    if (entry.action === "agent-run" && entry.outcome !== "intended") return;
    const message = "only the outcome of an agent-run has tokens";
    ctx.addIssue({ code: "custom", path: ["tokens"], message });
  });

export type AuditEntry = z.infer<typeof entrySchema>;

/** Invalid audit line or file; `issues` holds one line per problem. */
export class AuditLogError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "AuditLogError";
    this.issues = issues;
  }
}

/** `entry` as its line of the log, validated, its keys in schema order. */
export function auditLine(entry: AuditEntry): string {
  const result = entrySchema.safeParse(entry);
  if (!result.success) throw new AuditLogError(issueLines(result.error.issues));
  return `${JSON.stringify(result.data)}\n`;
}

/** The file of the log an entry written at `at` belongs to. */
export function auditPath(at: string): string {
  return `audit/${at.slice(0, 7)}.jsonl`;
}

function lineEntry(raw: string): AuditEntry | string[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return ["not JSON"];
  }
  const result = entrySchema.safeParse(value);
  return result.success ? result.data : issueLines(result.error.issues);
}

/**
 * The entries of the log's `text` in the order written. One invalid line voids the whole text: a
 * budget must not be computed from a part of the log.
 */
export function parseAuditLog(text: string): AuditEntry[] {
  const entries: AuditEntry[] = [];
  const issues: string[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    if (raw === "") continue;
    const read = lineEntry(raw);
    if (Array.isArray(read)) {
      issues.push(...read.map((issue) => `line ${String(index + 1)}: ${issue}`));
    } else entries.push(read);
  }
  if (issues.length > 0) throw new AuditLogError(issues);
  return entries;
}

const COLUMNS = [
  "at",
  "run",
  "automation",
  "action",
  "subject",
  "head",
  "level",
  "policy",
  "outcome",
  "reason",
  "tokens",
] as const;

/** The entries as CSV with a header line; an empty cell is a value the entry does not have. */
export function auditCsv(entries: readonly AuditEntry[]): string {
  const rows = entries.map((entry) => COLUMNS.map((column) => String(entry[column] ?? "")));
  return formatCsv([COLUMNS, ...rows]);
}

/** One readable line per entry. */
export function auditText(entries: readonly AuditEntry[]): string {
  return entries
    .map(({ at, automation, action, subject, outcome, reason, tokens }) => {
      const used = tokens === undefined ? "" : ` (${String(tokens)} tokens)`;
      return `${at} ${automation} ${action} ${subject} ${outcome}: ${reason}${used}\n`;
    })
    .join("");
}

const fileSchema = z.object({
  type: z.literal("file"),
  sha: commitSchema,
  encoding: z.string(),
  content: z.string(),
});
const blobSchema = z.object({ encoding: z.literal("base64"), content: z.string() });
const objectSchema = z.object({ sha: commitSchema });

function answered<T>(schema: z.ZodType<T>, json: unknown): T {
  const result = schema.safeParse(json);
  if (result.success) return result.data;
  throw new GithubResponseError(issueLines(result.error.issues));
}

/**
 * GitHub's answer for a file: its blob SHA and its base64 content, which is null for a file over
 * 1 MB (`encoding: "none"`): the blob has it.
 */
export function parseContentsFile(json: unknown): { sha: string; base64: string | null } {
  const { sha, encoding, content } = answered(fileSchema, json);
  return { sha, base64: encoding === "base64" ? content : null };
}

/** The base64 content of GitHub's answer for a blob. */
export const parseBlob = (json: unknown): string => answered(blobSchema, json).content;

/** The id of the git object GitHub's answer names. */
export const parseObjectSha = (json: unknown): string => answered(objectSchema, json).sha;
