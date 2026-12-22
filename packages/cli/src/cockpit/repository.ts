import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  DEFAULT_BASE,
  OPEN_SNAPSHOT_PATH,
  OpenSnapshotError,
  PolicyError,
  evidenceDir,
  fetchHeadsCommand,
  isIsoDate,
  judgeHead,
  parseOpenSnapshot,
  parsePolicy,
  reviewQueue,
  shownText,
} from "@aletha/core";
import type { HeadFolder, HeadJudgement, OpenPull, OpenSnapshot, Policy } from "@aletha/core";
import { EvidenceFailure, boundedMatcher, commitChanges, holdsCommit } from "../evidence/index.ts";
import { LocalError, workTreeTop } from "../local/index.ts";
import {
  MetricsFailure,
  TREE_TEXT_BOUNDS,
  readTreeFiles,
  readTreeTexts,
  resolveRef,
} from "../metrics/index.ts";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";

// What the offline cockpit commands read: the snapshot of `cockpit fetch`, the policy of the
// default branch and, from git objects, the evidence at each open head this clone holds. Nothing
// is checked out or run, and no file of a pull request is read from the work tree.

/** A refusal of a `cockpit` command: its lines go to stderr and the command exits 1. */
export class CockpitFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.name = "CockpitFailure";
    this.lines = lines;
  }
}

/** Where a command runs and prints; tests pass their own. */
export interface CockpitContext {
  readonly cwd: string;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

export function cockpitContext(): CockpitContext {
  return {
    cwd: process.cwd(),
    now: () => new Date(),
    log: (line) => {
      console.log(line);
    },
    error: (line) => {
      console.error(line);
    },
  };
}

/** Runs `action`; a refusal of any reader the cockpit uses goes to `error`, exit code 1. */
export function guarded(context: CockpitContext, action: () => void): number {
  try {
    action();
    return 0;
  } catch (error) {
    if (error instanceof CockpitFailure || error instanceof MetricsFailure) {
      for (const line of error.lines) context.error(shownText(line));
      return 1;
    }
    if (error instanceof EvidenceFailure || error instanceof LocalError) {
      context.error(shownText(`cockpit: ${error.message}`));
      return 1;
    }
    throw error;
  }
}

/** `--on` as a day, by default today in UTC; refuses anything else for `command`. */
export function dayOf(command: string, on: string | undefined, { now }: CockpitContext): string {
  const today = now().toISOString().slice(0, 10);
  if (on === undefined) return today;
  if (!isIsoDate(on)) {
    throw new CockpitFailure([`${command}: --on ${JSON.stringify(on)} is no real YYYY-MM-DD date`]);
  }
  if (on > today) throw new CockpitFailure([`${command}: --on ${on} is after today (UTC)`]);
  return on;
}

const FETCH = "fix: write it with `aletha cockpit fetch`";

/** The snapshot `file` (from `cwd`), by default the one at the repository `root`. */
function readOpen(command: string, file: string | undefined, root: string, cwd: string) {
  const shown = file ?? OPEN_SNAPSHOT_PATH;
  const path = file === undefined ? join(root, OPEN_SNAPSHOT_PATH) : resolve(cwd, file);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    const reason = missing ? "no such file" : String(error);
    throw new CockpitFailure([`${command}: cannot read ${shown}: ${reason}`, FETCH]);
  }
  try {
    return parseOpenSnapshot(JSON.parse(text));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new CockpitFailure([`${command}: ${shown} is not JSON`, FETCH]);
    }
    if (!(error instanceof OpenSnapshotError)) throw error;
    throw new CockpitFailure([
      `${command}: ${shown} is not a valid snapshot:`,
      ...error.issues.map((issue) => `  ${issue}`),
      FETCH,
    ]);
  }
}

/**
 * The policy committed on the default branch as this clone last fetched it, never the work tree's:
 * a reviewer may have the pull request checked out that changes the protected paths.
 */
function defaultPolicy(command: string, branch: string, root: string): Policy {
  const ref = `refs/remotes/origin/${branch}`;
  const files = readTreeFiles(resolveRef(command, ref, root), root);
  const text = readTreeTexts(files, [DEFAULT_POLICY_PATH], root, TREE_TEXT_BOUNDS);
  const where = `${DEFAULT_POLICY_PATH} on origin/${branch}`;
  try {
    return parsePolicy(JSON.parse(text[DEFAULT_POLICY_PATH] ?? ""));
  } catch (error) {
    const fix = `fix: merge a valid policy (aletha policy check), then git fetch origin ${branch}`;
    if (error instanceof SyntaxError) {
      throw new CockpitFailure([`${command}: ${where} is missing or not JSON`, fix]);
    }
    if (!(error instanceof PolicyError)) throw error;
    const issues = error.issues.map((issue) => `  ${issue}`);
    throw new CockpitFailure([`${command}: ${where} is invalid:`, ...issues, fix]);
  }
}

/** What the judgement of a head reads of its evidence folder. */
const JUDGED_FILE = /^(?:evidence\.json|criteria\.json|review\.json|summary\.md|P\d+\.txt)$/;

/** The evidence folder of `issue` at the commit `sha`. */
function folderAt(sha: string, issue: number, root: string): HeadFolder {
  const dir = evidenceDir(issue);
  const files = readTreeFiles(sha, root).filter(({ path }) => path.startsWith(dir));
  const names = files.map(({ path }) => path.slice(dir.length));
  const wanted = names.filter((name) => JUDGED_FILE.test(name)).map((name) => `${dir}${name}`);
  const texts = Object.entries(readTreeTexts(files, wanted, root, TREE_TEXT_BOUNDS));
  return {
    issue,
    texts: Object.fromEntries(texts.map(([path, text]) => [path.slice(dir.length), text])),
    entries: names.map((name) => ({ name, isFile: true })),
  };
}

/** The judgement of the head of `pull`; null when this clone does not hold it. */
function headOf(pull: OpenPull, policy: Policy, root: string): HeadJudgement | null {
  if (!holdsCommit(root, pull.headSha)) return null;
  const change = commitChanges(root, policy.base ?? DEFAULT_BASE, pull.headSha);
  const issue = pull.ticket?.number;
  const folder = issue === undefined ? null : folderAt(pull.headSha, issue, root);
  return judgeHead(change, folder, { strip: stripVTControlCharacters, match: boundedMatcher() });
}

/** Everything the offline commands know about the open pull requests. */
export interface OpenState {
  readonly root: string;
  readonly open: OpenSnapshot;
  readonly policy: Policy;
  readonly heads: ReadonlyMap<number, HeadJudgement>;
  /** How to bring the heads this clone lacks; null when it holds them all. */
  readonly fetchHeads: string | null;
}

/**
 * Reads the snapshot, the default branch's policy and the heads. Refuses for `command` outside a
 * repository, without a snapshot, for one of another repository than the policy's `board.repo`,
 * and without a valid policy.
 */
export function readOpenState(
  command: string,
  file: string | undefined,
  { cwd }: Pick<CockpitContext, "cwd">,
): OpenState {
  const root = workTreeTop(cwd);
  const open = readOpen(command, file, root, cwd);
  const policy = defaultPolicy(command, open.defaultBranch, root);
  const own = policy.board?.repo;
  if (own?.toLowerCase() !== open.repo.toLowerCase()) {
    throw new CockpitFailure([
      `${command}: the snapshot is of ${open.repo}, but the policy names ${own ?? "no repository"}`,
      FETCH,
    ]);
  }
  const waiting = open.pulls.filter(({ draft }) => !draft);
  const heads = new Map(
    waiting.flatMap((pull) => {
      const head = headOf(pull, policy, root);
      return head === null ? [] : [[pull.number, head] as const];
    }),
  );
  const lacking = waiting.map(({ number }) => number).filter((number) => !heads.has(number));
  const fetchHeads = lacking.length === 0 ? null : fetchHeadsCommand(lacking, policy);
  return { root, open, policy, heads, fetchHeads };
}

/** The review queue of `state` on the day `on`. */
export function queueOf({ open, policy, heads }: OpenState, on: string) {
  return reviewQueue({ open, policy, on, heads });
}
