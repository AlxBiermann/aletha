import { z } from "zod";
import { staleReason } from "./change-key.ts";

// The evidence bundle of an issue: `.aletha/evidence/<N>/evidence.json`, one `P<n>.txt`
// transcript per run, the optional `review.json` of the `review-pr` skill, the `criteria.json`
// that `tools/ticket.mjs start` freezes and the agent's `summary.md` for the owner (both
// validated by Stage 0 only), the `usage.jsonl` the stop hook appends the ticket sessions'
// token usage to (#635, `usageFileIssues`) and the `rounds.jsonl` of gated stops and red pre-push
// runs (#612, `roundsFileIssues`). The reference is the Stage 0 reader
// `tools/lib/evidence-bundle.mjs`: both admit `rounds.jsonl` since #870, but only the product
// validates its lines. An unknown key is an error here (Stage 0 ignores it), so a misspelt
// `expectOutput` fails closed instead of dropping its assertion.

/**
 * Repo-relative POSIX path of the folder that holds every issue's bundle, with a trailing slash:
 * the only root anything writes to, and the only one a reader of the current tree looks at.
 */
export const EVIDENCE_ROOT = ".aletha/evidence/";

/**
 * Every root a bundle was ever committed under: the current root first, then former roots, oldest
 * last. Only readers of git history take more than `EVIDENCE_ROOT`: a commit's tree keeps the root
 * of its time. Each is a literal path from the repository root, never a pattern.
 */
export const EVIDENCE_ROOTS: readonly string[] = [EVIDENCE_ROOT, ".trellis/evidence/"];

/** Repo-relative POSIX folder of the Delos receipts (#585), with a trailing slash. */
export const DELOS_RECEIPTS_ROOT = ".delos/receipts/";

/**
 * Every repo-relative POSIX prefix no key covers: the product's change key and `sourceHash` leave
 * out each path under one of them. The evidence folder, and the Delos receipts
 * (`.delos/receipts/<N>.json`, `<N>.bundle.json`, #585, #869), which are committed after the run
 * they record and are bound to the change key, so counting them would stale every receipt. Delos
 * keys its own source state over exactly these two prefixes (AlxBiermann/delos#114): the rest of
 * `.delos/` (its keys among it) still counts.
 */
const UNKEYED_ROOTS: readonly string[] = [EVIDENCE_ROOT, DELOS_RECEIPTS_ROOT];

/** Whether a key covers the repo-relative POSIX `path`: it lies under none of `UNKEYED_ROOTS`. */
export function isKeyed(path: string): boolean {
  return !UNKEYED_ROOTS.some((root) => path.startsWith(root));
}

/** What a folder listing reports an entry as: a regular file, a directory, or anything else. */
export type FolderEntryKind = "file" | "directory" | "other";

/** One entry of a folder listing; a symbolic link is `other`, whatever it points at. */
export interface FolderEntry {
  readonly name: string;
  readonly kind: FolderEntryKind;
}

/** The one shape every entry directly under an unkeyed root has, and how to say it. */
interface UnkeyedRootRule {
  readonly root: string;
  readonly kind: FolderEntryKind;
  readonly name: RegExp;
  readonly holds: string;
}

const EVIDENCE_ROOT_RULE: UnkeyedRootRule = {
  root: EVIDENCE_ROOT,
  kind: "directory",
  name: /^[1-9]\d*$/,
  holds: `${EVIDENCE_ROOT} holds only the ticket folders <N>/, each a directory`,
};

const RECEIPTS_ROOT_RULE: UnkeyedRootRule = {
  root: DELOS_RECEIPTS_ROOT,
  kind: "file",
  name: /^[1-9]\d*(\.bundle)?\.json$/,
  holds: `${DELOS_RECEIPTS_ROOT} holds only the Delos receipts <N>.json and <N>.bundle.json, each a regular file`,
};

/** `path` as one shell word: as it is when it needs no quoting, else in single quotes. */
function shellWord(path: string): string {
  return /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

/** The line refusing `path`, a `kind` entry that breaks `rule`, with the command that removes it. */
function strayLine(rule: UnkeyedRootRule, path: string, kind: FolderEntryKind | "root"): string {
  const what = kind === "root" ? "no directory" : `unexpected ${kind === "other" ? "entry" : kind}`;
  const rm = kind === "directory" ? "rm -r" : "rm";
  return `${path}: ${what}; ${rule.holds}. Fix: remove it: ${rm} ${shellWord(path)}`;
}

/** One line per entry of `listing` that breaks `rule`; null is a root that is no directory. */
function strayIssues(rule: UnkeyedRootRule, listing: readonly FolderEntry[] | null): string[] {
  if (listing === null) return [strayLine(rule, rule.root.slice(0, -1), "root")];
  return listing
    .filter((entry) => entry.kind !== rule.kind || !rule.name.test(entry.name))
    .map((entry) => strayLine(rule, `${rule.root}${entry.name}`, entry.kind));
}

/**
 * Problems of the two roots no key covers (`isKeyed`), given their listings (empty when a root is
 * absent, null when it is there but no directory): directly under `.aletha/evidence/` only ticket
 * folders `<N>/`, under `.delos/receipts/` only regular files `<N>.json` and `<N>.bundle.json`.
 * Anything else could change after review and proofs without staling them (#915), so each is
 * named with the command that removes it.
 */
export function unkeyedRootIssues(
  evidence: readonly FolderEntry[] | null,
  receipts: readonly FolderEntry[] | null,
): string[] {
  return [
    ...strayIssues(EVIDENCE_ROOT_RULE, evidence),
    ...strayIssues(RECEIPTS_ROOT_RULE, receipts),
  ];
}

const BUNDLE_FILE = "evidence.json";
const REVIEW_FILE = "review.json";
const CRITERIA_FILE = "criteria.json";
const SUMMARY_FILE = "summary.md";
/** The usage file of a bundle folder (#635): one line per agent session's token totals. */
export const USAGE_FILE = "usage.jsonl";
/** The rounds file of a bundle folder (#612): one line per gated stop and red pre-push run. */
export const ROUNDS_FILE = "rounds.jsonl";
/** Every file name a bundle folder may hold besides the `P<n>.txt` transcripts of its runs. */
const FOLDER_FILES: readonly string[] = [
  BUNDLE_FILE,
  REVIEW_FILE,
  CRITERIA_FILE,
  SUMMARY_FILE,
  USAGE_FILE,
  ROUNDS_FILE,
];
const PROOF_ID = /^P\d+$/;
const TRANSCRIPT_FILE = /^(P\d+)\.txt$/;
/** The issue number and the `-` after it, right after the branch prefix. */
const ISSUE_AFTER_PREFIX = /^(\d+)-/;

/** Repo-relative POSIX path of an issue's bundle folder under `root`, with a trailing slash. */
export function evidenceDir(issue: number, root = EVIDENCE_ROOT): string {
  return `${root}${String(issue)}/`;
}

/** Repo-relative POSIX path of an issue's `evidence.json` under `root`. */
export function evidenceBundlePath(issue: number, root = EVIDENCE_ROOT): string {
  return `${evidenceDir(issue, root)}${BUNDLE_FILE}`;
}

/** Repo-relative POSIX path of a run's transcript under `root`. */
export function evidenceTranscriptPath(issue: number, id: string, root = EVIDENCE_ROOT): string {
  return `${evidenceDir(issue, root)}${id}.txt`;
}

/** Repo-relative POSIX path of an issue's `usage.jsonl` under `root`. */
export function evidenceUsagePath(issue: number, root = EVIDENCE_ROOT): string {
  return `${evidenceDir(issue, root)}${USAGE_FILE}`;
}

/** Repo-relative POSIX path of an issue's `rounds.jsonl` under `root`. */
export function evidenceRoundsPath(issue: number, root = EVIDENCE_ROOT): string {
  return `${evidenceDir(issue, root)}${ROUNDS_FILE}`;
}

/** Whether `id` is a proof id (`P1`, `P12`). */
export function isProofId(id: string): boolean {
  return PROOF_ID.test(id);
}

/** `<prefix><N>-…`, the ticket branch pattern for messages; `prefix` is `policy.branchPrefix`. */
export function branchPattern(prefix: string): string {
  return `${prefix}<N>-…`;
}

/**
 * Issue number of a `<prefix><N>-<slug>` branch (`N` a positive safe integer), otherwise null.
 * `prefix` is `policy.branchPrefix`, matched literally; an empty one is a caller error and throws.
 */
export function issueFromBranch(branch: string, prefix: string): number | null {
  if (prefix === "") throw new TypeError("issueFromBranch needs a non-empty branch prefix");
  if (!branch.startsWith(prefix)) return null;
  const issue = Number(ISSUE_AFTER_PREFIX.exec(branch.slice(prefix.length))?.[1]);
  return Number.isSafeInteger(issue) && issue > 0 ? issue : null;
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

/**
 * A repo-relative POSIX path: no leading `/`, `~` or drive letter, no backslash or control
 * character, no blank, `.` or `..` segment.
 */
function isRelativePosixPath(path: string): boolean {
  return (
    !/^(?:\/|~|[A-Za-z]:)/.test(path) &&
    !path.includes("\\") &&
    !Array.from({ length: path.length }, (_, i) => path.charCodeAt(i)).some(
      (c) => c < 0x20 || c === 0x7f,
    ) &&
    path.split("/").every((s) => s.trim() !== "" && s !== "." && s !== "..")
  );
}

/** A string with a non-whitespace character; the value itself stays as written. */
const nonBlank = z.string().refine((s) => s.trim() !== "", "must be a non-empty string");

const artifactSchema = z.strictObject({
  kind: z.enum(["screenshot", "video", "trace"]),
  path: z
    .string()
    .refine(
      isRelativePosixPath,
      "must be a relative POSIX path: no leading /, ~ or drive letter, no backslash or control character, no blank, . or .. segment",
    ),
  chapter: nonBlank.optional(),
});

const runSchema = z.strictObject({
  id: z.string().regex(PROOF_ID, "must look like P1"),
  claim: nonBlank,
  command: nonBlank,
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
  // The branch's change key (`changeKey` in `./change-key.ts`, #263, #192), written by both writers;
  // optional because records from before #155 lack it, and such a run is stale.
  changeHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex characters")
    .optional(),
  artifacts: z.array(artifactSchema).optional(),
});

const bundleSchema = z.strictObject({
  schema: z.literal(1),
  issue: z.int().positive(),
  runs: z.array(runSchema).min(1, "must list at least one run; capture proofs with `evidence run`"),
});

export type EvidenceRun = z.infer<typeof runSchema>;
export type EvidenceBundle = z.infer<typeof bundleSchema>;

/** Invalid bundle; `issues` holds one line per problem, each starting with the path it is about. */
export class EvidenceError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "EvidenceError";
    this.issues = issues;
  }
}

/** One entry of a bundle folder, as a directory listing reports it. */
interface EvidenceFolderEntry {
  name: string;
  isFile: boolean;
}

/**
 * The facts the cross-field rules need, read leniently from unvalidated input: a value the schema
 * rejects becomes `undefined` (issue), `null` (a run without a proof id) or `[]` (runs).
 */
const crossFieldShape = z
  .object({
    issue: z.int().positive().optional().catch(undefined),
    runs: z
      .array(
        z
          .object({ id: z.string().regex(PROOF_ID), transcript: z.unknown().optional() })
          .nullable()
          .catch(null),
      )
      .catch([]),
  })
  .catch({ issue: undefined, runs: [] });

/**
 * Rules across fields, read from the unvalidated input so that they are reported together with
 * the schema's findings: the bundle belongs to `issue`, ids are unique, transcripts sit in place
 * under `root`. Returns the problems (`<key.path>: <message>`) and the proof ids of the runs.
 */
function crossFieldIssues(
  input: unknown,
  issue: number,
  root: string,
): { issues: string[]; ids: Set<string> } {
  const issues: string[] = [];
  const ids = new Set<string>();
  const facts = crossFieldShape.parse(input);
  if (facts.issue !== undefined && facts.issue !== issue) {
    issues.push(`issue: is ${String(facts.issue)}, expected ${String(issue)} (from the branch)`);
  }
  facts.runs.forEach((run, i) => {
    if (run === null) return;
    if (ids.has(run.id)) {
      issues.push(`runs.${String(i)}.id: duplicate ${run.id}; each proof criterion has one run`);
    }
    ids.add(run.id);
    const expected = evidenceTranscriptPath(issue, run.id, root);
    if (typeof run.transcript === "string" && run.transcript !== expected) {
      issues.push(`runs.${String(i)}.transcript: must be ${JSON.stringify(expected)}`);
    }
  });
  return { issues, ids };
}

/** Whether a folder entry is allowed: a file named in `FOLDER_FILES`, or a transcript of `ids`. */
function allowedEntry({ name, isFile }: EvidenceFolderEntry, ids: ReadonlySet<string>): boolean {
  if (!isFile) return false;
  const transcriptId = TRANSCRIPT_FILE.exec(name)?.[1];
  return FOLDER_FILES.includes(name) || (transcriptId !== undefined && ids.has(transcriptId));
}

/**
 * Problems with the bundle folder `dir`, given its entries and the proof ids of its runs: it holds
 * only `evidence.json`, `review.json`, `criteria.json`, `summary.md`, `usage.jsonl`,
 * `rounds.jsonl` and the `P<n>.txt` transcripts of the runs, each a regular file, and every run's
 * transcript.
 */
function folderIssues(
  entries: readonly EvidenceFolderEntry[],
  ids: ReadonlySet<string>,
  dir: string,
): string[] {
  const present = new Set<string>();
  const issues: string[] = [];
  for (const entry of entries) {
    if (allowedEntry(entry, ids)) {
      present.add(entry.name);
      continue;
    }
    issues.push(
      `${dir}${entry.name}: unexpected ${entry.isFile ? "file" : "entry"}; a bundle folder holds only ${FOLDER_FILES.join(", ")} and the P<n>.txt transcripts of its runs`,
    );
  }
  for (const id of ids) {
    if (!present.has(`${id}.txt`)) {
      issues.push(`${dir}${BUNDLE_FILE}: ${id}: transcript ${dir}${id}.txt is missing`);
    }
  }
  return issues;
}

/**
 * Validates parsed JSON as the evidence bundle of `issue` under `root`, together with the `entries`
 * of its folder; throws an `EvidenceError` naming every problem at once: each key path of
 * `evidence.json`, each stray entry and each missing transcript. `root` is the current root
 * unless a reader of git history found the bundle under a former one (`EVIDENCE_ROOTS`).
 */
export function parseEvidenceBundle(
  input: unknown,
  issue: number,
  entries: readonly EvidenceFolderEntry[],
  root = EVIDENCE_ROOT,
): EvidenceBundle {
  const file = evidenceBundlePath(issue, root);
  const result = bundleSchema.safeParse(input);
  const schemaIssues = result.success
    ? []
    : result.error.issues.map(
        (i) => `${i.path.length === 0 ? "(root)" : i.path.map(String).join(".")}: ${i.message}`,
      );
  const cross = crossFieldIssues(input, issue, root);
  const issues = [
    ...[...schemaIssues, ...cross.issues].map((line) => `${file}: ${line}`),
    ...folderIssues(entries, cross.ids, evidenceDir(issue, root)),
  ];
  if (result.success && issues.length === 0) return result.data;
  throw new EvidenceError(issues);
}

/** Compact JSON for comparison, or undefined when the record cannot be compared. */
function comparableRecord(text: string, replace?: (key: string, value: unknown) => unknown) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  try {
    return JSON.stringify(parsed, replace);
  } catch (error) {
    // A deeply nested record can parse but exceed the stack limit when rewritten.
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

/**
 * Whether two `evidence.json` texts are one record moved from evidence root `from` to `to`: equal
 * once each `transcript` under `from` names the same file under `to`. A move is no change to the
 * records; text that is no JSON is never the same record.
 */
export function sameMovedRecord(before: string, after: string, from: string, to: string): boolean {
  const moved = (key: string, value: unknown) =>
    key === "transcript" && typeof value === "string" && value.startsWith(from)
      ? `${to}${value.slice(from.length)}`
      : value;
  const expected = comparableRecord(before, moved);
  return expected !== undefined && expected === comparableRecord(after);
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

/** What `evidenceRunProblems` judges: the runs of the parsed bundle of `issue`, and the tree's answers. */
interface EvidenceRunsInput {
  readonly issue: number;
  readonly runs: readonly EvidenceRun[];
  /** The change key of the branch as it is now. */
  readonly current: string;
  /** The stored transcript of a run. */
  readonly transcriptOf: (run: EvidenceRun) => string;
}

/**
 * One line per problem of the stored runs, judged as data (no proof runs): a run that did not pass
 * against its transcript (`runFailure`), and a run whose `changeHash` is not `current`
 * (`staleReason`). Each line names the record, the run and the command that captures it again.
 * The rules of Stage 0's `checkRuns` (`tools/gate/checks/evidence.mjs`) without its proof-command
 * rule, and with the change key as the only current key.
 */
export function evidenceRunProblems(input: EvidenceRunsInput, strip: ControlStripper): string[] {
  const { issue, runs, current, transcriptOf } = input;
  return runs.flatMap((run) => {
    const where = `${evidenceBundlePath(issue)}: ${run.id}`;
    const failure = runFailure(run, transcriptOf(run), strip);
    const stale = staleReason(run.changeHash, current);
    const capture = `aletha evidence run ${run.id} "<claim>" -- <command>`;
    return [
      ...(failure === null ? [] : [`${where}: ${failure}; capture it again: ${capture}`]),
      ...(stale === null ? [] : [`${where}: stale, ${stale}; re-run: aletha evidence rerun`]),
    ];
  });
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
    ...(run.changeHash === undefined ? {} : { changeHash: run.changeHash }),
    ...(run.artifacts === undefined ? {} : { artifacts: run.artifacts }),
  };
}

/** The `evidence.json` text of `issue` with `runs`: sorted by id, two-space JSON, final newline. */
export function serializeEvidenceBundle(issue: number, runs: readonly EvidenceRun[]): string {
  const bundle = { schema: 1, issue, runs: sortRuns(runs).map(orderedRun) };
  return `${JSON.stringify(bundle, null, 2)}\n`;
}
