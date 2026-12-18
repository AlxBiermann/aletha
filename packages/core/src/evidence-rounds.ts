import { z } from "zod";
import { EVIDENCE_ROOT, evidenceRoundsPath } from "./evidence.ts";
import { CHECK_ID, CHECK_ID_MESSAGE } from "./gate-config.ts";
import { issueLines } from "./github-snapshot.ts";

const checkId = z.string().regex(CHECK_ID, CHECK_ID_MESSAGE);

const stopLineSchema = z
  .strictObject({
    schema: z.literal(1),
    /** When the stop was gated: an ISO 8601 date-time in UTC. */
    at: z.iso.datetime(),
    source: z.literal("stop"),
    /** The harness's session id; null when the stop input named none. */
    session: z.string().min(1).nullable(),
    verdict: z.enum(["green", "red", "handoff"]),
    /** The checks that were red; none on a red stop whose gate config was refused. */
    red: z.array(checkId),
  })
  .refine((line) => line.verdict !== "green" || line.red.length === 0, {
    path: ["red"],
    message: "a green stop has no red checks",
  });

const prePushLineSchema = z.strictObject({
  schema: z.literal(1),
  /** When the red gate run before a push ended: an ISO 8601 date-time in UTC. */
  at: z.iso.datetime(),
  source: z.literal("pre-push"),
  red: z.array(checkId).min(1, "a red run before a push names its red checks"),
});

const roundsLineSchema = z.discriminatedUnion("source", [stopLineSchema, prePushLineSchema]);

/** One line of a rounds file (#612): a gated stop of a session, or a red gate run before a push. */
export type RoundsLine = z.infer<typeof roundsLineSchema>;

/**
 * Invalid rounds file or line; `issues` holds one problem each: `line <n>: <key>: <message>` from
 * `parseRoundsFile`, `<key>: <message>` from `roundsLine`.
 */
export class RoundsFileError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "RoundsFileError";
    this.issues = issues;
  }
}

/** `line` as the text of one rounds-file line, validated; throws `RoundsFileError` when invalid. */
export function roundsLine(line: RoundsLine): string {
  const result = roundsLineSchema.safeParse(line);
  if (!result.success) throw new RoundsFileError(issueLines(result.error.issues));
  return `${JSON.stringify(result.data)}\n`;
}

/** The problems of one raw line at `where`, or its parsed line. */
function parsedLine(raw: string, where: string): RoundsLine | string[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return [`${where}: not JSON`];
    throw error;
  }
  const result = roundsLineSchema.safeParse(value);
  if (result.success) return result.data;
  return issueLines(result.error.issues).map((issue) => `${where}: ${issue}`);
}

/**
 * Every line of a rounds file, in file order. The file is only ever appended to, so writers that
 * append at the same time never lose a line. Throws `RoundsFileError` naming each bad line by
 * number: a line that is no JSON or does not match the line schema.
 */
export function parseRoundsFile(text: string): RoundsLine[] {
  const lines: RoundsLine[] = [];
  const issues: string[] = [];
  text.split("\n").forEach((raw, index) => {
    if (raw.trim() === "") return;
    const parsed = parsedLine(raw, `line ${String(index + 1)}`);
    if (Array.isArray(parsed)) issues.push(...parsed);
    else lines.push(parsed);
  });
  if (issues.length > 0) throw new RoundsFileError(issues);
  return lines;
}

/**
 * Problems of the `rounds.jsonl` text of `issue`'s bundle under `root`, each starting with its
 * path: every line `parseRoundsFile` refuses. None for a valid file.
 */
export function roundsFileIssues(issue: number, text: string, root = EVIDENCE_ROOT): string[] {
  try {
    parseRoundsFile(text);
    return [];
  } catch (error) {
    if (!(error instanceof RoundsFileError)) throw error;
    return error.issues.map((problem) => `${evidenceRoundsPath(issue, root)}: ${problem}`);
  }
}
