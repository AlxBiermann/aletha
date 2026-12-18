import { createHash } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  formatVerifyRunRecord,
  lintVerifyRecords,
  setVerifyMapStatus,
  verifyMapPath,
  verifyRecordFiles,
  verifyRecordId,
  verifyRecordMapText,
  verifyRecordPath,
} from "@aletha/core";
import type {
  VerifyRecordsLint,
  VerifySkillInput,
  VerifySkillLint,
  VerifyVerdict,
} from "@aletha/core";

/**
 * The sha256 of each file a record of `id` binds, read now; null for one that is no regular file
 * or cannot be read.
 */
export function recordHashes(skill: string, id: string): Record<string, string | null> {
  return Object.fromEntries(
    verifyRecordFiles(id).map((path) => [
      path,
      fileHash(join(skill, path), path === verifyMapPath(id)),
    ]),
  );
}

/** System errors and paths or file sizes Node itself refuses before returning the bytes. */
function isFileError(error: unknown, path: string): boolean {
  if (!(error instanceof Error && "code" in error)) return false;
  return (
    "syscall" in error ||
    error.code === "ERR_ACCESS_DENIED" ||
    error.code === "ERR_FS_FILE_TOO_LARGE" ||
    error.code === "ERR_STRING_TOO_LONG" ||
    error.code === "ERR_FS_EISDIR" ||
    (error.code === "ERR_INVALID_ARG_VALUE" && path.includes("\0"))
  );
}

/** One filesystem lookup or read. An inaccessible path supplies no data for a verify decision. */
export function probePath<T>(path: string, probe: (path: string) => T): T | null {
  try {
    return probe(path);
  } catch (error) {
    if (isFileError(error, path)) return null;
    throw error;
  }
}

/** The sha256 of a regular file (a map's without its `status` and `last_verified`), or null. */
function fileHash(file: string, isMap: boolean): string | null {
  if (probePath<Stats>(file, lstatSync)?.isFile() !== true) return null;
  const content = isMap
    ? probePath(file, (path) => readFileSync(path, "utf8"))
    : probePath<Buffer>(file, readFileSync);
  if (content === null) return null;
  const hashed = typeof content === "string" ? verifyRecordMapText(content) : content;
  return createHash("sha256").update(hashed).digest("hex");
}

/** The error code (`EACCES`) or message of a failed read. */
function readError(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string")
    return error.code;
  return error instanceof Error ? error.message : String(error);
}

/**
 * The record lint of a skill read by `readSkillDir` at `skill`. Only the records of maps marked
 * verified are read and only their files hashed, so a record beside a draft is never opened; a
 * record that cannot be read is a finding of its map, not a refusal of the skill.
 */
export function checkRecords(
  skill: string,
  input: VerifySkillInput,
  lint: VerifySkillLint,
): VerifyRecordsLint {
  const recordFiles = input.entries
    .filter((entry) => entry.kind === "file" && verifyRecordId(entry.path) !== null)
    .map(({ path }) => path);
  const verified = lint.features.filter(({ status }) => status === "verified");
  const records: Record<string, string> = {};
  const unreadable: Record<string, string> = {};
  const hashes: Record<string, string | null> = {};
  for (const { id } of verified) {
    Object.assign(hashes, recordHashes(skill, id));
    const path = verifyRecordPath(id);
    if (!recordFiles.includes(path)) continue;
    try {
      records[path] = readFileSync(join(skill, path), "utf8");
    } catch (error) {
      unreadable[path] = readError(error);
    }
  }
  const features = lint.features.map(({ id, map, status }) => ({
    id,
    status,
    mapText: input.texts[map],
  }));
  return lintVerifyRecords({ features, recordFiles, records, unreadable, hashes });
}

/** Writes `text` to `file` through a temp file beside it and a rename, so no reader sees half. */
function writeAtomic(file: string, text: string): void {
  const temp = join(dirname(file), `.${basename(file)}.${String(process.pid)}.tmp`);
  try {
    writeFileSync(temp, text);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Sets the map's `status` (and `last_verified` unless `date` is null) in place. */
function setStatus(skill: string, id: string, status: "verified" | "draft", date: string | null) {
  const file = join(skill, verifyMapPath(id));
  const text = readFileSync(file, "utf8");
  const next = setVerifyMapStatus(text, status, date);
  if (next === null) {
    throw new Error(`${verifyMapPath(id)} has no status or last_verified line in its frontmatter`);
  }
  if (next !== text) writeAtomic(file, next);
}

/** What `--record` needs besides the run: the skill, the hashes taken before it, date, version. */
export interface RecordRequest {
  readonly skill: string;
  readonly feature: string;
  readonly before: Readonly<Record<string, string | null>>;
  readonly date: string;
  readonly version: string;
}

/** The files whose hash after the run differs from before it, or that are missing. */
function changedDuringRun(request: RecordRequest): string[] {
  const after = recordHashes(request.skill, request.feature);
  return Object.keys(request.before).filter(
    (path) => request.before[path] === null || after[path] !== request.before[path],
  );
}

/** After a pass: the record first, then the map, so a half-done write leaves a draft. */
function recordPass(request: RecordRequest): string {
  const { skill, feature, before, date, version } = request;
  const files = Object.fromEntries(
    Object.entries(before).map(([path, hash]) => [path, hash ?? ""]),
  );
  const record = { schema: 1, feature, verdict: "ok", date, aletha: version, files } as const;
  writeAtomic(join(skill, verifyRecordPath(feature)), formatVerifyRunRecord(record));
  setStatus(skill, feature, "verified", date);
  return `recorded ${verifyRecordPath(feature)}: ${verifyMapPath(feature)} is verified, last_verified ${date}`;
}

/** After a failure: the record first, then the map, so no valid record outlives the failure. */
function recordFailure(request: RecordRequest): string {
  const { skill, feature } = request;
  const path = verifyRecordPath(feature);
  const file = join(skill, path);
  const removed = probePath<Stats>(file, lstatSync) !== null;
  rmSync(file, { force: true });
  setStatus(skill, feature, "draft", null);
  return `${verifyMapPath(feature)} is a draft; ${removed ? `removed ${path}` : "no record"}`;
}

/**
 * `drive --record`: after a pass whose files did not change during the run, writes the record and
 * marks the map verified; otherwise removes the record and marks the map a draft. Prints one line
 * and returns the verdict, failed in the step `record` when the files changed or a write failed.
 */
export function applyRecord(verdict: VerifyVerdict, request: RecordRequest): VerifyVerdict {
  const failures = [...verdict.failures];
  try {
    const changed = verdict.pass ? changedDuringRun(request) : [];
    if (changed.length > 0) {
      const message = `${changed.join(", ")} changed during the run, so it is not recorded; drive again`;
      failures.push({ step: "record", message });
    }
    const line =
      verdict.pass && changed.length === 0 ? recordPass(request) : recordFailure(request);
    console.log(line);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    failures.push({ step: "record", message: `could not write the record: ${reason}` });
  }
  return { pass: verdict.pass && failures.length === verdict.failures.length, failures };
}
