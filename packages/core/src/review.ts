import { z } from "zod";
import { EVIDENCE_ROOTS, evidenceDir, isKeyed } from "./evidence.ts";

// The review record of an issue: `.aletha/evidence/<N>/review.json`, written by the author from
// the findings of a second agent (skill `review-pr`). The reference is Stage 0's `validateReview`
// in `tools/review.mjs`, which the gate check `review` and `ship` still run: the same keys and
// structure rules here, with the same verdict and the same named key on every case of
// `fixtures/review/cases.json`. The CLI compares `changedHash` with the evidence change key.

const REVIEW_FILE = "review.json";

/** Only paths covered by the change key count; Markdown needs no independent review. */
export function reviewRequired(paths: readonly string[]): boolean {
  return paths.some((path) => !path.endsWith(".md") && isKeyed(path));
}

export function reviewRecordPath(issue: number): string {
  return `${evidenceDir(issue)}${REVIEW_FILE}`;
}

/**
 * Globs (`*` within one path segment) of every issue's review record path, one per evidence root
 * of `roots` (`EVIDENCE_ROOTS` by default: git history keeps records under former roots).
 */
export function reviewRecordGlobs(roots: readonly string[] = EVIDENCE_ROOTS): string[] {
  return roots.map((root) => `${root}*/${REVIEW_FILE}`);
}

/** Finding severities, most severe first. */
const REVIEW_SEVERITIES = ["blocker", "major", "minor", "nit"] as const;

/** Severities whose findings need a resolution: a reviewer correcting the author's work. */
export const MUST_RESOLVE: readonly string[] = ["blocker", "major"];

const RESOLUTION = /^(fixed|ticket:#[1-9]\d*|wontfix: \S.*)$/;
const RESOLUTION_FORMAT = '"fixed", "ticket:#<n>", or "wontfix: <reason>"';
const RESOLUTION_MESSAGE = `must be ${RESOLUTION_FORMAT}`;

/**
 * `N` of the path `<root><N>/review.json` (`N` a positive safe integer, `root` one of `roots`,
 * `EVIDENCE_ROOTS` by default), else null.
 */
export function reviewRecordIssue(
  path: string,
  roots: readonly string[] = EVIDENCE_ROOTS,
): number | null {
  for (const root of roots) {
    const issue = Number(path.slice(root.length, -`/${REVIEW_FILE}`.length));
    const valid = Number.isSafeInteger(issue) && issue > 0;
    if (valid && path === `${evidenceDir(issue, root)}${REVIEW_FILE}`) return issue;
  }
  return null;
}

/** A string with a non-whitespace character; the value itself stays as written. */
const nonBlank = (message: string) =>
  z.string({ error: message }).refine((s) => s.trim() !== "", message);

const findingSchema = z.strictObject(
  {
    severity: z.enum(REVIEW_SEVERITIES, {
      error: `must be one of ${REVIEW_SEVERITIES.join(", ")}`,
    }),
    file: nonBlank("must be a non-empty string"),
    line: z
      .number({ error: "must be a positive integer or null" })
      .refine((n) => Number.isInteger(n) && n > 0, "must be a positive integer or null")
      .nullable(),
    summary: nonBlank("must be a non-empty string"),
    resolution: z
      .string({ error: RESOLUTION_MESSAGE })
      .regex(RESOLUTION, RESOLUTION_MESSAGE)
      .optional(),
  },
  { error: "must be an object" },
);

const HEX_64 = "must be 64 lowercase hex characters";
const changeKey = z.string({ error: HEX_64 }).regex(/^[0-9a-f]{64}$/, HEX_64);
const HEX_40 = "must be 40 lowercase hex characters";

/** A review round: what it judged, and whether it started from nothing or from the round before. */
const roundSchema = z.strictObject(
  {
    kind: z.enum(["one-pass", "two-pass", "delta"], {
      error: "must be one of one-pass, two-pass, delta",
    }),
    commit: z.string({ error: HEX_40 }).regex(/^[0-9a-f]{40}$/, HEX_40),
    changedHash: changeKey,
  },
  { error: "must be an object" },
);

const roundsSchema = z
  .array(roundSchema, { error: "must be a list of rounds" })
  .min(1, "must be a list of at least one round");

/** The schema of the record of `issue`: its `issue` key must name it. */
function recordSchema(issue: number): z.ZodType<ReviewRecord> {
  return z.strictObject(
    {
      schema: z.literal(1, { error: "must be 1" }),
      issue: z.literal(issue, { error: `must be ${String(issue)}, the issue of its folder` }),
      reviewer: nonBlank("must name the harness and agent that reviewed"),
      changedHash: changeKey,
      verdict: z.enum(["approve", "changes-requested"], {
        error: 'must be "approve" or "changes-requested"',
      }),
      rounds: roundsSchema.optional(),
      findings: z.array(findingSchema, {
        error: "must be an array (empty when the reviewer found nothing)",
      }),
    },
    { error: "must be a JSON object" },
  );
}

export type ReviewFinding = z.infer<typeof findingSchema>;

/** A valid review record. */
export interface ReviewRecord {
  schema: 1;
  issue: number;
  reviewer: string;
  changedHash: string;
  verdict: "approve" | "changes-requested";
  /** Oldest first; the last one is the round the record is about. Records before #1257 have none. */
  rounds?: z.infer<typeof roundsSchema> | undefined;
  findings: ReviewFinding[];
}

/** Invalid record; `issues` holds one `<dotted.key.path>: <message>` line per key. */
export class ReviewError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "ReviewError";
    this.issues = issues;
  }
}

const firstKind = z.array(z.object({ kind: z.unknown() }).catch({ kind: undefined }));

/** The facts the rules across fields need, read leniently from unvalidated input. */
const crossFieldShape = z
  .object({
    verdict: z.unknown().optional(),
    changedHash: z.unknown().optional(),
    rounds: z.unknown().optional(),
    findings: z
      .array(
        z
          .object({ severity: z.unknown().optional(), resolution: z.unknown().optional() })
          .nullable()
          .catch(null),
      )
      .nullable()
      .catch(null),
  })
  .catch({ verdict: undefined, changedHash: undefined, rounds: undefined, findings: null });

/** Rules across rounds: the first is no delta, the last of valid ones judged the record's change. */
function roundIssues({ rounds, changedHash }: z.infer<typeof crossFieldShape>): [string, string][] {
  if (firstKind.safeParse(rounds).data?.[0]?.kind === "delta") {
    return [["rounds.0.kind", "cannot be delta: nothing was reviewed before"]];
  }
  const valid = roundsSchema.safeParse(rounds);
  if (!valid.success || valid.data.at(-1)?.changedHash === changedHash) return [];
  return [["rounds", "must end with the round of the record's changedHash"]];
}

/**
 * Rules across fields, as `[key, message]`: a blocker or major finding needs a resolution, and
 * `changes-requested` needs findings. Read from the unvalidated input, so they are reported
 * together with the schema's problems, as Stage 0 does.
 */
function crossFieldIssues(input: unknown): [string, string][] {
  const facts = crossFieldShape.parse(input);
  const { verdict, findings } = facts;
  const issues = roundIssues(facts);
  if (findings === null) return issues;
  findings.forEach((finding, i) => {
    const severity = finding?.severity;
    if (typeof severity !== "string" || !MUST_RESOLVE.includes(severity)) return;
    if (finding?.resolution !== undefined) return;
    issues.push([
      `findings.${String(i)}.resolution`,
      `${severity} finding has no resolution; it needs ${RESOLUTION_FORMAT}`,
    ]);
  });
  if (verdict === "changes-requested" && findings.length === 0) {
    issues.push(["findings", 'must hold every finding when the verdict is "changes-requested"']);
  }
  return issues;
}

/** `[key, message]` per schema problem; an unknown key is named on its own path. */
function schemaIssues(issues: readonly z.core.$ZodIssue[]): [string, string][] {
  return issues.flatMap((issue): [string, string][] => {
    const path = issue.path.map(String);
    if (issue.code === "unrecognized_keys") {
      return issue.keys.map((key) => [[...path, key].join("."), "unknown key"]);
    }
    return [[path.length === 0 ? "(root)" : path.join("."), issue.message]];
  });
}

/**
 * Validates parsed JSON as the review record of `issue`; throws a `ReviewError` naming every
 * invalid key once (`(root)` when the input is no object), schema problems first.
 */
export function parseReviewRecord(input: unknown, issue: number): ReviewRecord {
  const result = recordSchema(issue).safeParse(input);
  const seen = new Set<string>();
  const issues: string[] = [];
  const found = [
    ...(result.success ? [] : schemaIssues(result.error.issues)),
    ...crossFieldIssues(input),
  ];
  for (const [key, message] of found) {
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(`${key}: ${message}`);
  }
  if (result.success && issues.length === 0) return result.data;
  throw new ReviewError(issues);
}
