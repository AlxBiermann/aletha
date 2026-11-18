import { z } from "zod";

// The evidence bundle of an issue: `.trellis/evidence/<N>/evidence.json`, one `P<n>.txt`
// transcript per run, and the optional `review.json` of the `review-pr` skill. The reference is the
// Stage 0 reader `tools/lib/evidence-bundle.mjs`: every bundle it accepts parses here unchanged.

/** Repo-relative POSIX path of the folder that holds every issue's bundle, with a trailing slash. */
export const EVIDENCE_ROOT = ".trellis/evidence/";

const BUNDLE_FILE = "evidence.json";
const REVIEW_FILE = "review.json";
const PROOF_ID = /^P\d+$/;
const TRANSCRIPT_FILE = /^(P\d+)\.txt$/;
const AGENT_BRANCH = /^agent\/(\d+)-/;

/** Repo-relative POSIX path of an issue's bundle folder, with a trailing slash. */
export function evidenceDir(issue: number): string {
  return `${EVIDENCE_ROOT}${String(issue)}/`;
}

/** Repo-relative POSIX path of an issue's `evidence.json`. */
export function evidenceBundlePath(issue: number): string {
  return `${evidenceDir(issue)}${BUNDLE_FILE}`;
}

/** Repo-relative POSIX path of a run's transcript. */
export function evidenceTranscriptPath(issue: number, id: string): string {
  return `${evidenceDir(issue)}${id}.txt`;
}

/** Whether `id` is a proof id (`P1`, `P12`). */
export function isProofId(id: string): boolean {
  return PROOF_ID.test(id);
}

/** Issue number of an `agent/<N>-<slug>` branch, otherwise null. */
export function issueFromBranch(branch: string): number | null {
  const match = AGENT_BRANCH.exec(branch);
  return match?.[1] === undefined ? null : Number(match[1]);
}

/** The compile error of an `expectOutput` pattern, or null when it is a valid regex (flag `m`). */
export function outputPatternError(pattern: string): string | null {
  if (pattern === "") return "must be a non-empty string";
  try {
    new RegExp(pattern, "m");
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** A repo-relative POSIX path: no leading `/`, no backslash, no empty, `.` or `..` segment. */
function isRelativePosixPath(path: string): boolean {
  return (
    !path.startsWith("/") &&
    !path.includes("\\") &&
    path.split("/").every((s) => s !== "" && s !== "." && s !== "..")
  );
}

const artifactSchema = z.strictObject({
  kind: z.enum(["screenshot", "video", "trace"]),
  path: z
    .string()
    .refine(isRelativePosixPath, "must be a relative POSIX path without empty, . or .. segments"),
  chapter: z.string().trim().min(1).optional(),
});

const runSchema = z.strictObject({
  id: z.string().regex(PROOF_ID, "must look like P1"),
  claim: z.string().trim().min(1, "must be a non-empty string"),
  command: z.string().trim().min(1, "must be a non-empty string"),
  expectExit: z.int().min(0).max(255),
  expectOutput: z
    .string()
    .superRefine((pattern, ctx) => {
      const error = outputPatternError(pattern);
      if (error !== null)
        ctx.addIssue({ code: "custom", message: `not a regular expression: ${error}` });
    })
    .optional(),
  exitCode: z.int(),
  transcript: z.string(),
  sourceHash: z.string().regex(/^[0-9a-fA-F]{64}$/, "must be 64 hex characters"),
  artifacts: z.array(artifactSchema).optional(),
});

const bundleSchema = z.strictObject({
  schema: z.literal(1),
  issue: z.int().positive(),
  runs: z.array(runSchema).min(1, "must list at least one run; capture proofs with `evidence run`"),
});

export type EvidenceRun = z.infer<typeof runSchema>;
export type EvidenceBundle = z.infer<typeof bundleSchema>;

/** Invalid bundle; `issues` holds one `<file>: <dotted.key.path>: <message>` line per problem. */
export class EvidenceError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "EvidenceError";
    this.issues = issues;
  }
}

/** Rules across fields: the bundle belongs to `issue`, ids are unique, transcripts sit in place. */
function crossFieldIssues(bundle: EvidenceBundle, issue: number): string[] {
  const issues: string[] = [];
  if (bundle.issue !== issue) {
    issues.push(`issue: is ${String(bundle.issue)}, expected ${String(issue)} (from the branch)`);
  }
  const seen = new Set<string>();
  bundle.runs.forEach((run, i) => {
    if (seen.has(run.id)) {
      issues.push(`runs.${String(i)}.id: duplicate ${run.id}; each proof criterion has one run`);
    }
    seen.add(run.id);
    const expected = evidenceTranscriptPath(issue, run.id);
    if (run.transcript !== expected) {
      issues.push(`runs.${String(i)}.transcript: must be ${JSON.stringify(expected)}`);
    }
  });
  return issues;
}

/**
 * Validates parsed JSON as the evidence bundle of `issue`; throws an `EvidenceError` naming the
 * file and each key path.
 */
export function parseEvidenceBundle(input: unknown, issue: number): EvidenceBundle {
  const file = evidenceBundlePath(issue);
  const result = bundleSchema.safeParse(input);
  const issues = result.success
    ? crossFieldIssues(result.data, issue)
    : result.error.issues.map(
        (i) => `${i.path.length === 0 ? "(root)" : i.path.map(String).join(".")}: ${i.message}`,
      );
  if (result.success && issues.length === 0) return result.data;
  throw new EvidenceError(issues.map((line) => `${file}: ${line}`));
}

/** One entry of a bundle folder, as a directory listing reports it. */
export interface EvidenceFolderEntry {
  name: string;
  isFile: boolean;
}

/**
 * Problems with the folder of `issue`'s bundle, given its entries: it holds only `evidence.json`,
 * `review.json` and the `P<n>.txt` transcripts of the bundle's runs, and every run's transcript.
 */
export function evidenceFolderIssues(
  entries: readonly EvidenceFolderEntry[],
  bundle: EvidenceBundle,
  issue: number,
): string[] {
  const dir = evidenceDir(issue);
  const ids = new Set(bundle.runs.map((r) => r.id));
  const present = new Set<string>();
  const issues: string[] = [];
  for (const { name, isFile } of entries) {
    const transcriptId = TRANSCRIPT_FILE.exec(name)?.[1];
    const known =
      name === BUNDLE_FILE ||
      name === REVIEW_FILE ||
      (transcriptId !== undefined && ids.has(transcriptId));
    if (isFile && known) {
      present.add(name);
      continue;
    }
    issues.push(
      `${dir}${name}: unexpected ${isFile ? "file" : "entry"}; a bundle folder holds only ${BUNDLE_FILE}, ${REVIEW_FILE} and the P<n>.txt transcripts of its runs`,
    );
  }
  for (const id of ids) {
    if (!present.has(`${id}.txt`)) {
      issues.push(
        `${evidenceBundlePath(issue)}: ${id}: transcript ${evidenceTranscriptPath(issue, id)} is missing`,
      );
    }
  }
  return issues;
}

/** Runs ordered by the number in their id (`P2` before `P10`). */
function sortRuns(runs: readonly EvidenceRun[]): EvidenceRun[] {
  return [...runs].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

/** Replaces the run with the same id, or adds it; runs come back ordered by id number. */
export function upsertRun(runs: readonly EvidenceRun[], run: EvidenceRun): EvidenceRun[] {
  return sortRuns([...runs.filter((r) => r.id !== run.id), run]);
}

/** Removes terminal control sequences (ANSI colours); injected so `core` needs no Node builtins. */
export type ControlStripper = (text: string) => string;

/**
 * Why a run did not pass, or null when it did: the exit code must equal `expectExit` and, when
 * `expectOutput` is set, the regex (flag `m`) must match `output` with control sequences stripped.
 */
export function runFailure(
  run: EvidenceRun,
  output: string,
  strip: ControlStripper,
): string | null {
  if (run.exitCode !== run.expectExit) {
    return `exit ${String(run.exitCode)}, expected ${String(run.expectExit)}`;
  }
  if (run.expectOutput !== undefined && !new RegExp(run.expectOutput, "m").test(strip(output))) {
    return `output does not match /${run.expectOutput}/`;
  }
  return null;
}

/** A run with its keys in the order `tools/evidence.mjs` writes them. */
function orderedRun(run: EvidenceRun): EvidenceRun {
  return {
    id: run.id,
    claim: run.claim,
    command: run.command,
    expectExit: run.expectExit,
    ...(run.expectOutput === undefined ? {} : { expectOutput: run.expectOutput }),
    exitCode: run.exitCode,
    transcript: run.transcript,
    sourceHash: run.sourceHash,
    ...(run.artifacts === undefined ? {} : { artifacts: run.artifacts }),
  };
}

/** The `evidence.json` text of `issue` with `runs`: sorted by id, two-space JSON, final newline. */
export function serializeEvidenceBundle(issue: number, runs: readonly EvidenceRun[]): string {
  const bundle = { schema: 1, issue, runs: sortRuns(runs).map(orderedRun) };
  return `${JSON.stringify(bundle, null, 2)}\n`;
}
