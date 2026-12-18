import { z } from "zod";
import { readFrontmatter } from "./feature-map.ts";

/**
 * The run record of one feature of a verify skill (#370): `features/<id>.run.json`, written only by
 * `aletha verify drive <id> --record` after a pass. It binds the feature id, the verdict, the date
 * and CLI version of the run, and the sha256 of each file the run took from the skill
 * (`verifyRecordFiles`). It is evidence for a reviewer, not a signature: a record written by hand
 * with the right hashes passes.
 */
export const verifyRunRecordSchema = z.strictObject({
  schema: z.literal(1),
  feature: z.string().min(1),
  verdict: z.literal("ok", { error: 'must be "ok": only a passing run is recorded' }),
  date: z.iso.date(),
  aletha: z.string().min(1),
  files: z.record(
    z.string(),
    z.string().regex(/^[0-9a-f]{64}$/, { error: "must be a sha256 in lowercase hex" }),
  ),
});

export type VerifyRunRecord = z.infer<typeof verifyRunRecordSchema>;

/** The record of feature `id`, relative to the skill folder. */
export function verifyRecordPath(id: string): string {
  return `features/${id}.run.json`;
}

/** The map of feature `id`, relative to the skill folder. */
export function verifyMapPath(id: string): string {
  return `features/${id}.md`;
}

const RECORD_PATH = /^features\/([^/]+)\.run\.json$/;

/** The feature id of a record path `features/<id>.run.json`, or null. */
export function verifyRecordId(path: string): string | null {
  return RECORD_PATH.exec(path)?.[1] ?? null;
}

/**
 * The files a record of feature `id` binds, relative to the skill folder, sorted: what the run
 * executes of the skill (`app.mjs`, the driver) and the map it verifies. `SKILL.md` is out: it is
 * the agent's instructions, the run never reads it, and an edit there would make every record
 * stale. The app's own source is out too: the run exercised whatever `--root` held.
 */
export function verifyRecordFiles(id: string): string[] {
  return ["app.mjs", `drivers/${id}.mjs`, verifyMapPath(id)];
}

/** The frontmatter keys `--record` sets, and which a map's hash therefore leaves out. */
const RECORD_KEYS = ["status", "last_verified"] as const;

/** The 1-based frontmatter lines of `status` and `last_verified` in a map, where present. */
function recordKeyLines(text: string): Map<string, number> {
  const { keyLines, bodyLine } = readFrontmatter(text);
  const lines = new Map<string, number>();
  for (const key of RECORD_KEYS) {
    const line = keyLines.get(key);
    if (line !== undefined && line < bodyLine) lines.set(key, line);
  }
  return lines;
}

/**
 * The text of a map that a record hashes: the map without its frontmatter lines `status` and
 * `last_verified`, so that `--record` can set them without changing the hash.
 */
export function verifyRecordMapText(text: string): string {
  const dropped = new Set(recordKeyLines(text).values());
  return text
    .split("\n")
    .filter((_, index) => !dropped.has(index + 1))
    .join("\n");
}

/**
 * The map with its `status` line set to `status` and, unless `date` is null, its `last_verified`
 * line set to `date`; every other byte unchanged (a line's `\r` kept). Null when the frontmatter
 * lacks a line to set.
 */
export function setVerifyMapStatus(
  text: string,
  status: "verified" | "draft",
  date: string | null,
): string | null {
  const lines = recordKeyLines(text);
  const values = new Map<number, string>();
  const statusLine = lines.get("status");
  if (statusLine === undefined) return null;
  values.set(statusLine, `status: ${status}`);
  if (date !== null) {
    const dateLine = lines.get("last_verified");
    if (dateLine === undefined) return null;
    values.set(dateLine, `last_verified: ${date}`);
  }
  return text
    .split("\n")
    .map((line, index) => {
      const value = values.get(index + 1);
      if (value === undefined) return line;
      return line.endsWith("\r") ? `${value}\r` : value;
    })
    .join("\n");
}

/** A record's text: two-space JSON with a final newline, its files sorted by path. */
export function formatVerifyRunRecord(record: VerifyRunRecord): string {
  const files = Object.fromEntries(
    Object.entries(record.files).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return `${JSON.stringify({ ...record, files }, null, 2)}\n`;
}

/** What `verifyRecordProblem` compares: the feature, its map's frontmatter, its record, hashes. */
export interface VerifyRecordCheck {
  id: string;
  /** The map's `last_verified` as its frontmatter holds it. */
  lastVerified: unknown;
  /** The record's text; undefined when there is no record file. */
  record: string | undefined;
  /** Why the record file could not be read (for example `EACCES`); undefined when it was read. */
  unreadable?: string | undefined;
  /** The current sha256 of each of `verifyRecordFiles(id)`; null for a missing or unreadable file. */
  hashes: Readonly<Record<string, string | null>>;
}

/** The first issue of a failed parse as `<path>: <message>`. */
function issueText(error: z.ZodError): string {
  const [issue] = error.issues;
  if (issue === undefined) return "invalid";
  const path = issue.path.map(String).join(".");
  return path === "" ? issue.message : `${path}: ${issue.message}`;
}

/** The record parsed by the schema, or why it is none. */
function parseRecord(id: string, text: string): VerifyRunRecord | string {
  const path = verifyRecordPath(id);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return `${path} is not valid JSON`;
  }
  const parsed = verifyRunRecordSchema.safeParse(raw);
  return parsed.success ? parsed.data : `${path} is not a valid record: ${issueText(parsed.error)}`;
}

/** Why the record's files differ from the current ones, or null. */
function filesProblem(
  id: string,
  recorded: Readonly<Record<string, string>>,
  hashes: Readonly<Record<string, string | null>>,
): string | null {
  const expected = verifyRecordFiles(id);
  const named = Object.keys(recorded).sort();
  if (named.join("\n") !== expected.join("\n")) {
    return `the record names ${named.join(", ") || "no file"}, not ${expected.join(", ")}`;
  }
  const missing = expected.filter((path) => (hashes[path] ?? null) === null);
  if (missing.length > 0) {
    return `missing or unreadable since the recorded run: ${missing.join(", ")}`;
  }
  const changed = expected.filter((path) => hashes[path] !== recorded[path]);
  return changed.length > 0 ? `changed since the recorded run: ${changed.join(", ")}` : null;
}

/**
 * Why a map with `status: verified` is not backed by its record, or null when it is: the record
 * exists, parses by the schema (verdict `ok` included), names the feature, has the map's
 * `last_verified` as its date, and names exactly the current hashes of `verifyRecordFiles(id)`.
 */
export function verifyRecordProblem(check: VerifyRecordCheck): string | null {
  const { id } = check;
  const path = verifyRecordPath(id);
  if (check.unreadable !== undefined) return `${path} cannot be read: ${check.unreadable}`;
  if (check.record === undefined) return `no record ${path}`;
  const record = parseRecord(id, check.record);
  if (typeof record === "string") return record;
  if (record.feature !== id) return `the record is for feature "${record.feature}"`;
  if (record.date !== check.lastVerified) {
    return `the record's date ${record.date} is not last_verified ${String(check.lastVerified)}`;
  }
  return filesProblem(id, record.files, check.hashes);
}

/** A feature as the record lint needs it: its id, its map's text and frontmatter `status`. */
export interface VerifyRecordFeature {
  id: string;
  status: string | null;
  mapText: string | undefined;
}

/** What `lintVerifyRecords` checks: the features, the record files found and their contents. */
export interface VerifyRecordsInput {
  features: readonly VerifyRecordFeature[];
  /** Every regular file `features/<id>.run.json` of the skill. */
  recordFiles: readonly string[];
  /** The text of the record of each map marked verified, by path, where it could be read. */
  records: Readonly<Record<string, string>>;
  /** Why a record of a map marked verified could not be read, by path. */
  unreadable: Readonly<Record<string, string>>;
  /** The current sha256 of each file `verifyRecordFiles` names for a verified map; null: missing. */
  hashes: Readonly<Record<string, string | null>>;
}

/** One finding, the shape of `VerifySkillFinding`: file relative to the skill, line, message. */
export interface VerifyRecordFinding {
  file: string;
  line: number | null;
  message: string;
}

/** The record lint's verdict: the features verified by a matching record, the rest, findings. */
export interface VerifyRecordsLint {
  /** Ids of maps with `status: verified` and a matching record, sorted. */
  verified: string[];
  /** Ids of maps with `status: verified` without a matching record, sorted. */
  unrecorded: string[];
  /** Sorted by file and line. */
  findings: VerifyRecordFinding[];
}

/**
 * Checks each map with `status: verified` against its record (`verifyRecordProblem`) and finds
 * records without a map. A record next to a `draft` or `stale` map is ignored.
 */
export function lintVerifyRecords(input: VerifyRecordsInput): VerifyRecordsLint {
  const verified: string[] = [];
  const unrecorded: string[] = [];
  const findings: VerifyRecordFinding[] = [];
  for (const { id, status, mapText } of input.features) {
    if (status !== "verified" || mapText === undefined) continue;
    const problem = verifyRecordProblem({
      id,
      lastVerified: readFrontmatter(mapText).fields?.last_verified,
      record: input.records[verifyRecordPath(id)],
      unreadable: input.unreadable[verifyRecordPath(id)],
      hashes: input.hashes,
    });
    if (problem === null) {
      verified.push(id);
      continue;
    }
    unrecorded.push(id);
    findings.push({
      file: verifyMapPath(id),
      line: recordKeyLines(mapText).get("status") ?? null,
      message: `status verified without a recorded passing run of these files (${problem}); run aletha verify drive ${id} --record`,
    });
  }
  findings.push(...orphanFindings(input));
  findings.sort((a, b) => (a.file < b.file ? -1 : Number(a.file > b.file)));
  return { verified: verified.sort(), unrecorded: unrecorded.sort(), findings };
}

/** A finding for each record whose feature has no map. */
function orphanFindings(input: VerifyRecordsInput): VerifyRecordFinding[] {
  const ids = new Set(input.features.map(({ id }) => id));
  return input.recordFiles.flatMap((path) => {
    const id = verifyRecordId(path);
    if (id === null || ids.has(id)) return [];
    const message = `a run record without its feature map ${verifyMapPath(id)}; remove the record or restore the map`;
    return [{ file: path, line: null, message }];
  });
}
