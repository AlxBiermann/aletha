// The `--github <snapshot>` input of `aletha correct collect`: reads the snapshot of `correct
// fetch` and the agent branch prefix of the policy, and checks both before git history is read.
// A private capture (`fetch --with-review-context`, schema 2) gives the same entries; its texts are
// checked by the strict envelope reader, never queued or printed, and handed back only as
// candidates of an optional screening (`screen.ts`), for a compared repository.
// Offline; refusals are returned as lines, so `correct.ts` decides how to fail.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CorrectionSnapshotError,
  parseCorrectionScreening,
  parseCorrectionSnapshot,
  screeningCandidates,
} from "@aletha/core";
import type {
  Correction,
  CorrectionScreening,
  CorrectionSnapshot,
  PullCandidates,
} from "@aletha/core";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";

const COMMAND = "correct collect";

/** A GitHub repository, as `githubRepo` reads it from the `origin` remote URL. */
export interface OriginRepo {
  readonly owner: string;
  readonly repo: string;
}

/** The checked snapshot: the line output starts with and its queue entries since the date. */
export interface GithubSignals {
  readonly line: string;
  readonly entries: readonly Correction[];
  /** Review starts with their captured text; none without a capture or a GitHub `origin`. */
  readonly pulls: readonly PullCandidates[];
}

/** A refusal: its lines go to stderr; nothing has been written. */
export interface GithubRefusal {
  readonly refusal: readonly string[];
}

class Refusal extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

/** A key a valid snapshot or envelope can hold: any other is named `<key>`, never quoted. */
const KNOWN_KEY =
  /^(?:\d+|schema|snapshot|contexts|pull|source|body|diffHunk|repo|since|fetchedAt|pulls|number|url|headRefName|state|createdAt|closedAt|mergedAt|reviews|submittedAt|author|threads|path|line)$/;

const UNKNOWN_KEY = ": unknown key";

/** `path` up to its first segment that is no known key, which ends it as `<key>`. */
function maskedPath(path: string): string {
  const parts = path.split(".");
  const at = parts.findIndex((key) => !KNOWN_KEY.test(key) && key !== "(root)");
  return at === -1 ? path : [...parts.slice(0, at), "<key>"].join(".");
}

/**
 * An envelope issue `<path>: <message>` that quotes no key the file chose: an unknown key's path
 * is everything before the final `: unknown key`, so a key holding `: ` or `.` stays inside it;
 * any other issue whose path is not all known keys keeps only its masked path.
 */
function maskedIssue(issue: string): string {
  if (issue.endsWith(UNKNOWN_KEY)) {
    return `${maskedPath(issue.slice(0, -UNKNOWN_KEY.length))}${UNKNOWN_KEY}`;
  }
  const path = issue.slice(0, issue.indexOf(": "));
  return maskedPath(path) === path ? issue : `${maskedPath(path)}: invalid`;
}

/** Whether `input` claims to be a private capture: a JSON object with `schema` 2. */
const isEnvelope = (input: unknown) =>
  typeof input === "object" && input !== null && "schema" in input && input.schema === 2;

/**
 * The screening envelope, checked by the strict reader under `branchPrefix`, or
 * the refusal naming key paths (unknown keys masked), never a text.
 */
function readEnvelope(input: unknown, file: string, since: string, branchPrefix: string) {
  try {
    return parseCorrectionScreening(input, branchPrefix);
  } catch (error) {
    if (!(error instanceof CorrectionSnapshotError)) throw error;
    throw new Refusal([
      `${COMMAND}: --github ${file} is not a valid snapshot; nothing written:`,
      ...error.issues.map((issue) => `  ${maskedIssue(issue)}`),
      `fix: capture it again with \`aletha correct fetch --with-review-context --since ${since} --out <a new file>\``,
    ]);
  }
}

/** The JSON parser's reason without the excerpt of the text it quotes: only where it stopped. */
function syntaxReason(error: unknown): string {
  if (!(error instanceof SyntaxError)) return String(error);
  const position = /\bposition \d+/.exec(error.message)?.[0];
  return `SyntaxError: not valid JSON${position === undefined ? "" : ` at ${position}`}`;
}

/**
 * The snapshot `file` (from the cwd): schema 1 checked by `parseCorrectionSnapshot`, a schema-2
 * envelope with its contexts by `parseCorrectionScreening` under the policy of `root`.
 */
function readSnapshot(file: string, since: string, root: string): CorrectionScreening {
  let text: string;
  try {
    text = readFileSync(resolve(file), "utf8");
  } catch (error) {
    const reason =
      (error as NodeJS.ErrnoException).code === "ENOENT" ? "no such file" : String(error);
    throw new Refusal([
      `${COMMAND}: cannot read --github ${file}: ${reason}; nothing written`,
      `fix: write it with \`aletha correct fetch --since ${since} --out ${file}\``,
    ]);
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    throw new Refusal([
      `${COMMAND}: --github ${file} is not JSON: ${syntaxReason(error)}; nothing written`,
      `fix: write it again with \`aletha correct fetch --since ${since} --out ${file}\``,
    ]);
  }
  if (isEnvelope(input)) return readEnvelope(input, file, since, agentBranchPrefix(root));
  try {
    return { snapshot: parseCorrectionSnapshot(input), contexts: [] };
  } catch (error) {
    if (!(error instanceof CorrectionSnapshotError)) throw error;
    throw new Refusal([
      `${COMMAND}: --github ${file} is not a valid snapshot; nothing written:`,
      ...error.issues.map((issue) => `  ${issue}`),
      `fix: write it again with \`aletha correct fetch --since ${since} --out ${file}\``,
    ]);
  }
}

/**
 * The line naming `snapshot`; refuses one of another repository than `origin` (compared
 * case-insensitively, as GitHub does) and a `since` before the snapshot's, which would take
 * signals the snapshot never held as collected. Without a GitHub `origin` the line says so.
 */
function checkSnapshot(snapshot: CorrectionSnapshot, since: string, origin: OriginRepo | null) {
  const line = `github snapshot: ${snapshot.repo} from ${snapshot.since}, fetched ${snapshot.fetchedAt}`;
  if (origin !== null) {
    const name = `${origin.owner}/${origin.repo}`;
    if (name.toLowerCase() !== snapshot.repo.toLowerCase()) {
      throw new Refusal([
        `${COMMAND}: the snapshot is of ${snapshot.repo}, but the origin remote is ${name}; nothing written`,
        `fix: fetch one of this repository with \`aletha correct fetch --since ${since}\``,
      ]);
    }
  }
  if (since < snapshot.since) {
    throw new Refusal([
      `${COMMAND}: --since ${since} is before the snapshot's since ${snapshot.since}; it holds no signals from before then; nothing written`,
      `fix: collect --since ${snapshot.since} or later, or fetch again with \`aletha correct fetch --since ${since}\``,
    ]);
  }
  return origin === null ? `${line}; not compared: no GitHub origin remote` : line;
}

/** `branchPrefix` of the policy at the repository `root`: what marks an agent's pull request. */
function agentBranchPrefix(root: string): string {
  const path = join(root, DEFAULT_POLICY_PATH);
  const result = existsSync(path) ? readPolicyFile(path) : { problems: ["no such file"] as const };
  if ("policy" in result) return result.policy.branchPrefix;
  throw new Refusal([
    `${COMMAND}: agent pull requests are those on branchPrefix of ${DEFAULT_POLICY_PATH}, which cannot be used; nothing written:`,
    ...result.problems.map((problem) => `  ${problem}`),
    "fix: write a valid policy, then check it from the repo root: aletha policy check",
  ]);
}

/**
 * Reads the `--github` snapshot `file` and the policy of `root` and returns the snapshot's queue
 * entries since `since`, or the refusal lines for a missing, unreadable, non-JSON or invalid
 * snapshot (with each key path), one of another repository than `origin`, a `since` before the
 * snapshot's, and a missing or invalid policy.
 */
export function readGithubSignals(
  file: string,
  since: string,
  root: string,
  origin: OriginRepo | null,
): GithubSignals | GithubRefusal {
  try {
    const screening = readSnapshot(file, since, root);
    const line = checkSnapshot(screening.snapshot, since, origin);
    const { signals, pulls } = screeningCandidates(screening, since, agentBranchPrefix(root));
    return { line, entries: signals, pulls: origin === null ? [] : pulls };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { refusal: error.lines };
  }
}
