import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import {
  DELOS_RECEIPTS_ROOT,
  EVIDENCE_ROOT,
  EvidenceError,
  PolicyError,
  buildEvidenceAuditQuestion,
  evidenceBundlePath,
  evidenceDir,
  issueFromBranch,
  parseEvidenceBundle,
  parsePolicy,
  protectedFiles,
  unkeyedRootIssues,
} from "@aletha/core";
import type {
  BoundedMatcher,
  EvidenceAuditQuestion,
  EvidenceAuditSkip,
  EvidenceBundle,
  FolderEntry,
  Policy,
} from "@aletha/core";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { folderAt, isFileEntry, readBlobs, resolveHead, TREE_MODE } from "./audit-git.ts";
import type { AuditGit, Head, TreeEntry } from "./audit-git.ts";
import { boundedMatcher, findSecretsInBytes, unsafePattern } from "./audit-scan.ts";
import { EVIDENCE_RUN_ENV } from "./proof.ts";

// The evidence audit's source (#1109): the questions of #1108 about the committed proof runs of
// one ticket, prepared from one commit and released only after a complete secret scan. Read
// only: nothing is sent, run, fetched or written. docs/architecture/evidence.md, "Evidence audit
// inputs", says what is trusted and what a scan does not promise.

/** Bytes each input may take; a larger one is unsafe and never read. */
const CAPS = {
  policy: 1_048_576,
  record: 1_048_576,
  transcript: 1_048_576,
  /** The record and every transcript together. */
  total: 16_777_216,
} as const;

/** Why nothing was prepared; fixed texts, never an input value or an error message. */
const SKIP = {
  proof: "inside a proof run",
  gate: "inside the gate",
  ci: "in CI",
  snapshot: "no committed snapshot",
  base: "no trusted base",
  policy: "no trusted policy",
  unprotected: "policy not protected on the base",
  local: "local task storage",
  model: "not configured",
  hosted: "hosted provider not authorized",
  issue: "no issue",
  missing: "no committed evidence",
  unsafe: "unsafe evidence",
  pattern: "unsafe pattern",
  secret: "secret-shaped text",
  incomplete: "scan incomplete",
} as const;

type Destination = NonNullable<Policy["decisionModel"]>;

export interface EvidenceAuditOptions {
  /** Where to look for the repository; a subfolder of its work tree works too. */
  readonly cwd: string;
  /** The caller's environment: what says CI, gate or proof run, and where git is. */
  readonly env: NodeJS.ProcessEnv;
  /** The ticket, a positive decimal; without it the issue of the branch `HEAD` names. */
  readonly issue?: number | string;
  /** The caller's consent, for this call, that a hosted provider may receive the transcripts. */
  readonly authorizeHosted?: boolean;
  /**
   * One more scan every scanned text passes besides the built-in one, which it cannot replace:
   * true is a finding, a throw an incomplete scan.
   */
  readonly extraScan?: (bytes: Uint8Array) => boolean;
}

/** The prepared questions with what binds them locally; none of it is in a request. */
export interface EvidenceAuditPreparation {
  readonly issue: number;
  /** The commit `HEAD` named when the call began; every input is read from it. */
  readonly commit: string;
  /** The ids of the runs in the record, in its order. */
  readonly proofs: readonly string[];
  /** sha256 over the record's and the transcripts' exact bytes, each with its path and size. */
  readonly digest: string;
  /** The base policy's `decisionModel`: the only destination these requests may go to. */
  readonly destination: Destination;
  readonly questions: readonly (EvidenceAuditQuestion | EvidenceAuditSkip)[];
}

export interface EvidenceAuditSkipped {
  readonly skipped: string;
}

/**
 * A preparation with the base policy it was checked against, for the audit's own dispatch
 * (`audit.ts`): `decide` takes that policy, and reading it again could read another one. Never
 * printed, sent or returned by the package.
 */
export interface TrustedEvidenceAudit {
  readonly preparation: EvidenceAuditPreparation;
  readonly policy: Policy;
}

/** A scan that could not finish: nothing is released. */
class ScanIncomplete extends Error {}

/** Skip reason of a finding, or null for clean inputs; a throw is `ScanIncomplete`. */
type Scan = (inputs: readonly (Uint8Array | string)[]) => string | null;

function scanner(extra: EvidenceAuditOptions["extraScan"]): Scan {
  return (inputs) => {
    try {
      for (const input of inputs) {
        const bytes = typeof input === "string" ? Buffer.from(input, "utf8") : input;
        if (findSecretsInBytes(bytes).length > 0 || extra?.(bytes) === true) return SKIP.secret;
      }
      return null;
    } catch (error) {
      throw new ScanIncomplete("scan incomplete", { cause: error });
    }
  };
}

const set = (value: string | undefined): boolean => value !== undefined && value !== "";

/** Why `env` is no place for an audit: a proof run, the gate or CI. */
function contextSkip(env: NodeJS.ProcessEnv): string | null {
  if (set(env[EVIDENCE_RUN_ENV])) return SKIP.proof;
  if (set(env.ALETHA_GATE_JUDGE) || set(env.ALETHA_GATE_ROOT)) return SKIP.gate;
  const ci = env.CI?.toLowerCase();
  if (set(env.GITHUB_ACTIONS) || (set(ci) && ci !== "0" && ci !== "false")) return SKIP.ci;
  return null;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** `bytes` as UTF-8 text, or null when they are invalid UTF-8 or hold a NUL (binary). */
function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return UTF8.decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/** `text` as JSON, or undefined when it does not parse (also when nested too deep). */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) return undefined;
    throw error;
  }
}

/** The policy committed at `base`, or null when it is absent, irregular, oversize or invalid. */
function basePolicy(git: AuditGit, base: string): Policy | null {
  const parts = DEFAULT_POLICY_PATH.split("/");
  const folder = folderAt(git, base, parts.slice(0, -1));
  const name = parts.at(-1) ?? "";
  const entry = Array.isArray(folder) ? sizedFile(folder, name, CAPS.policy) : null;
  const [bytes] = entry === null ? [] : (readBlobs(git, [entry]) ?? []);
  const text = bytes === undefined ? null : textOf(bytes);
  try {
    return text === null ? null : parsePolicy(jsonOf(text));
  } catch (error) {
    if (error instanceof PolicyError) return null;
    throw error;
  }
}

/**
 * The destination the policy on the base commit opts in to, with that policy, or why there is
 * none: no base, no valid policy there, a policy no `protectedPaths` pattern covers, the local
 * tracker, no `decisionModel`, or a hosted one without the caller's consent.
 */
function trusted(head: Head, authorized: boolean): { policy: Policy; to: Destination } | string {
  if (head.base === null) return SKIP.base;
  const policy = basePolicy(head.git, head.base);
  if (policy === null) return SKIP.policy;
  if (protectedFiles([DEFAULT_POLICY_PATH], policy.protectedPaths).length === 0) {
    return SKIP.unprotected;
  }
  if (policy.tracker?.adapter === "local") return SKIP.local;
  const to = policy.decisionModel;
  if (to === undefined) return SKIP.model;
  if (to.provider !== "local" && !authorized) return SKIP.hosted;
  return { policy, to };
}

/** The issue asked for, else the one of `branch` under `prefix`; null when neither is valid. */
function issueOf(asked: number | string | undefined, branch: string | null, prefix: string) {
  if (asked === undefined) return branch === null ? null : issueFromBranch(branch, prefix);
  const digits = String(asked);
  const issue = Number(digits);
  return /^[1-9][0-9]*$/.test(digits) && Number.isSafeInteger(issue) ? issue : null;
}

const partsOf = (root: string): string[] => root.slice(0, -1).split("/");

/** A folder lookup as `unkeyedRootIssues` takes it. */
function listing(folder: TreeEntry[] | "absent" | "unsafe"): FolderEntry[] | null {
  if (folder === "absent") return [];
  if (folder === "unsafe") return null;
  return folder.map((entry) => {
    const kind = entry.mode === TREE_MODE ? "directory" : isFileEntry(entry) ? "file" : "other";
    return { name: entry.name, kind };
  });
}

/** The committed folder of `issue`, after the rules of both unkeyed roots; or why not. */
function committedFolder({ git, commit }: Head, issue: number): TreeEntry[] | string {
  const evidence = folderAt(git, commit, partsOf(EVIDENCE_ROOT));
  const receipts = folderAt(git, commit, partsOf(DELOS_RECEIPTS_ROOT));
  if (unkeyedRootIssues(listing(evidence), listing(receipts)).length > 0) return SKIP.unsafe;
  const folder = folderAt(git, commit, partsOf(evidenceDir(issue)));
  if (folder === "absent") return SKIP.missing;
  return folder === "unsafe" ? SKIP.unsafe : folder;
}

/** The entry named `name` in `folder` when it is a regular file of at most `cap` bytes. */
function sizedFile(folder: readonly TreeEntry[], name: string, cap: number) {
  const entry = folder.find((e) => e.name === name);
  if (entry === undefined || !isFileEntry(entry) || (entry.size ?? Infinity) > cap) return null;
  return entry;
}

interface StoredRecord {
  readonly bundle: EvidenceBundle;
  readonly bytes: Buffer;
  readonly size: number;
}

/** The record of `issue` in `folder`, scanned before it is decoded and parsed; or why not. */
function recordOf(
  git: AuditGit,
  folder: TreeEntry[],
  issue: number,
  scan: Scan,
): StoredRecord | string {
  const name = evidenceBundlePath(issue).slice(evidenceDir(issue).length);
  if (!folder.some((e) => e.name === name)) return SKIP.missing;
  const entry = sizedFile(folder, name, CAPS.record);
  const [bytes] = entry === null ? [] : (readBlobs(git, [entry]) ?? []);
  if (bytes === undefined) return SKIP.unsafe;
  const found = scan([bytes]);
  if (found !== null) return found;
  const text = textOf(bytes);
  const entries = folder.map((e) => ({ name: e.name, isFile: isFileEntry(e) }));
  try {
    const bundle = parseEvidenceBundle(text === null ? undefined : jsonOf(text), issue, entries);
    return { bundle, bytes, size: bytes.length };
  } catch (error) {
    if (error instanceof EvidenceError) return SKIP.unsafe;
    throw error;
  }
}

/** The transcripts of the record's runs, each read once, scanned, then decoded; or why not. */
function transcriptsOf(git: AuditGit, folder: TreeEntry[], record: StoredRecord, scan: Scan) {
  const dir = evidenceDir(record.bundle.issue).length;
  const entries = record.bundle.runs.map((run) =>
    sizedFile(folder, run.transcript.slice(dir), CAPS.transcript),
  );
  const total = entries.reduce((sum, e) => sum + (e?.size ?? Infinity), record.size);
  if (entries.includes(null) || total > CAPS.total) return SKIP.unsafe;
  const bytes = readBlobs(git, entries as TreeEntry[]);
  if (bytes === null) return SKIP.unsafe;
  const found = scan(bytes);
  if (found !== null) return found;
  const texts = bytes.map(textOf);
  return texts.includes(null) ? SKIP.unsafe : { bytes, texts: texts as string[] };
}

/** sha256 over each path, its size and its bytes, in path order. */
function digestOf(files: readonly { path: string; bytes: Uint8Array }[]): string {
  const hash = createHash("sha256");
  for (const { path, bytes } of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    hash.update(`${path}\0${String(bytes.length)}\0`);
    hash.update(bytes);
  }
  return hash.digest("hex");
}

/** What the requests send: each state's fields decoded, the state, and the request as encoded. */
function outbound(questions: readonly (EvidenceAuditQuestion | EvidenceAuditSkip)[]): string[] {
  return questions.flatMap((q) => {
    if (!("request" in q)) return [];
    const fields = Object.values(jsonOf(q.request.state) as Record<string, string>);
    return [...fields, q.request.state, JSON.stringify(q.request)];
  });
}

/**
 * The questions about the runs of `record`, with the proof ids and the digest; or why none is
 * released: an unsafe pattern, or a secret-shaped text in a decoded claim or command, a
 * control-stripped transcript or what a request sends.
 */
function released(record: StoredRecord, texts: readonly string[], scan: Scan) {
  const { runs } = record.bundle;
  if (runs.some((r) => r.expectOutput !== undefined && unsafePattern(r.expectOutput))) {
    return SKIP.pattern;
  }
  const decoded = [
    ...runs.flatMap((r) => [r.claim, r.command]),
    ...texts.map(stripVTControlCharacters),
  ];
  const found = scan(decoded);
  if (found !== null) return found;
  const bounded = boundedMatcher();
  const searches = { refused: false };
  const match: BoundedMatcher = (pattern, text) => {
    const result = bounded(pattern, text);
    searches.refused ||= result === "refused";
    return result;
  };
  const io = { strip: stripVTControlCharacters, match };
  const questions = runs.map((run, i) => buildEvidenceAuditQuestion(run, texts[i] ?? "", io));
  if (searches.refused) return SKIP.pattern;
  return scan(outbound(questions)) ?? questions;
}

/** The questions and their binding for `issue` at `head`; or why nothing is released. */
function prepared(head: Head, issue: number, scan: Scan) {
  const folder = committedFolder(head, issue);
  if (typeof folder === "string") return folder;
  const record = recordOf(head.git, folder, issue, scan);
  if (typeof record === "string") return record;
  const transcripts = transcriptsOf(head.git, folder, record, scan);
  if (typeof transcripts === "string") return transcripts;
  const questions = released(record, transcripts.texts, scan);
  if (typeof questions === "string") return questions;
  const { runs } = record.bundle;
  const files = [
    { path: evidenceBundlePath(issue), bytes: record.bytes },
    ...transcripts.bytes.map((bytes, i) => ({ path: runs[i]?.transcript ?? "", bytes })),
  ];
  return { proofs: runs.map((r) => r.id), digest: digestOf(files), questions };
}

/**
 * Prepares, without sending, one question (#1108) per committed proof run of a ticket, or says
 * why not as `{ skipped }`. Only where the policy committed at `DEFAULT_BASE` opts in through a
 * `decisionModel` and covers itself by `protectedPaths`; never in a proof run, the gate, CI or
 * local task storage, and for a hosted provider only with `authorizeHosted`. Every input comes
 * from the commit `HEAD` names when the call begins, read as git objects: nothing from the work
 * tree, the index or another commit, no fetch, no proof run. The record and transcripts, then
 * the decoded claims and commands, the control-stripped transcripts and every request are
 * scanned for Stage 0's secret families: one finding, or a scan that fails, releases nothing.
 */
export function prepareEvidenceAudit(
  options: EvidenceAuditOptions,
): EvidenceAuditPreparation | EvidenceAuditSkipped {
  const result = prepareTrustedEvidenceAudit(options);
  return "skipped" in result ? result : result.preparation;
}

/** `prepareEvidenceAudit` with the checked base policy beside the preparation. */
export function prepareTrustedEvidenceAudit(
  options: EvidenceAuditOptions,
): TrustedEvidenceAudit | EvidenceAuditSkipped {
  const context = contextSkip(options.env);
  if (context !== null) return { skipped: context };
  const head = resolveHead(options.cwd, options.env);
  if (head === null) return { skipped: SKIP.snapshot };
  const opted = trusted(head, options.authorizeHosted === true);
  if (typeof opted === "string") return { skipped: opted };
  const issue = issueOf(options.issue, head.branch, opted.policy.branchPrefix);
  if (issue === null) return { skipped: SKIP.issue };
  try {
    const result = prepared(head, issue, scanner(options.extraScan));
    if (typeof result === "string") return { skipped: result };
    const preparation = { issue, commit: head.commit, ...result, destination: opted.to };
    return { preparation, policy: opted.policy };
  } catch (error) {
    if (error instanceof ScanIncomplete) return { skipped: SKIP.incomplete };
    throw error;
  }
}
