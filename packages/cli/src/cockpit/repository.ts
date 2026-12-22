import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  DEFAULT_BASE,
  GATE_CONFIG_PATH,
  GATE_GROUPS,
  GateConfigError,
  OPEN_SNAPSHOT_PATH,
  OpenSnapshotError,
  PolicyError,
  evidenceDir,
  fetchHeadsCommand,
  isIsoDate,
  issueFromBranch,
  judgeHead,
  parseGateConfig,
  parseOpenSnapshot,
  parsePolicy,
  reviewQueue,
  shownText,
} from "@aletha/core";
import type {
  GateGroup,
  HeadFolder,
  HeadJudgement,
  OpenPull,
  OpenSnapshot,
  Policy,
} from "@aletha/core";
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

/** The default branch as the snapshot at the repository `root` names it; `main` before the first. */
export function defaultBranch(command: string, root: string): string {
  if (!existsSync(join(root, OPEN_SNAPSHOT_PATH))) return "main";
  return readOpen(command, undefined, root, root).defaultBranch;
}

/** The text of `path` on the default `branch` as this clone last fetched it; undefined without one. */
function defaultText(command: string, branch: string, path: string, root: string) {
  const files = readTreeFiles(resolveRef(command, `refs/remotes/origin/${branch}`, root), root);
  return readTreeTexts(files, [path], root, TREE_TEXT_BOUNDS)[path];
}

/**
 * The groups no row of the default branch's gate config `text` is in, so that no run can judge
 * them: all of them without a valid config.
 */
function emptyGroupsOf(text: string | undefined): GateGroup[] {
  try {
    const { checks } = parseGateConfig(JSON.parse(text ?? "null"));
    return GATE_GROUPS.filter((group) => !checks.some((check) => check.group === group));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof GateConfigError)) throw error;
    return [...GATE_GROUPS];
  }
}

/**
 * The policy committed on the default branch as this clone last fetched it, never the work tree's:
 * a reviewer may have the pull request checked out that changes the protected paths.
 */
export function defaultPolicy(command: string, branch: string, root: string): Policy {
  return policyOf(command, branch, defaultText(command, branch, DEFAULT_POLICY_PATH, root));
}

/** The policy in `text`, the file on the default `branch`; refuses for `command` without a valid one. */
export function policyOf(command: string, branch: string, text: string | undefined): Policy {
  const where = `${DEFAULT_POLICY_PATH} on origin/${branch}`;
  try {
    return parsePolicy(JSON.parse(text ?? ""));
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

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** The sha256 of the evidence record of `issue` at the commit `sha`; null without one there. */
export function bundleDigest(root: string, sha: string, issue: number): string | null {
  const text = folderAt(sha, issue, root).texts["evidence.json"];
  return text === undefined ? null : sha256(text);
}

/**
 * The judgement of the head of `pull`, or why this clone cannot give one; null when it does not
 * hold the head. One head nobody can compare must not hide the others.
 */
function headOf(pull: OpenPull, policy: Policy, root: string): HeadJudgement | string | null {
  if (issueFromBranch(pull.headBranch, policy.branchPrefix) !== (pull.ticket?.number ?? null)) {
    return "the snapshot names another ticket than the branch prefix on the default branch; fetch again";
  }
  if (!holdsCommit(root, pull.headSha)) return null;
  try {
    return judgedHead(pull, policy, root);
  } catch (error) {
    if (error instanceof EvidenceFailure) return error.message;
    if (error instanceof MetricsFailure) return error.lines.join(" ");
    throw error;
  }
}

function judgedHead(pull: OpenPull, policy: Policy, root: string): HeadJudgement {
  const change = commitChanges(root, policy.base ?? DEFAULT_BASE, pull.headSha);
  const issue = pull.ticket?.number;
  const folder = issue === undefined ? null : folderAt(pull.headSha, issue, root);
  const io = { strip: stripVTControlCharacters, match: boundedMatcher(), sha256 };
  return judgeHead(change, folder, io);
}

/** The commit `ref` names in the clone at `root`; null when git cannot say. */
export function commitAt(root: string, ref: string): string | null {
  const args = ["rev-parse", "--verify", "-q", "--end-of-options", `${ref}^{commit}`];
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * Judgements the running cockpit keeps from one page to the next, by everything they depend on: git
 * objects never change, so the same head against the same base is judged the same. Holds those of
 * the last state only.
 */
export type HeadMemo = Map<string, HeadJudgement>;

/** Everything the offline commands know about the open pull requests. */
export interface OpenState {
  readonly root: string;
  readonly open: OpenSnapshot;
  readonly policy: Policy;
  /** By number, the judgement of a head this clone holds, or why it cannot give one. */
  readonly heads: ReadonlyMap<number, HeadJudgement | string>;
  readonly emptyGroups: readonly GateGroup[];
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
  memo?: HeadMemo,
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
  const gate = defaultText(command, open.defaultBranch, GATE_CONFIG_PATH, root);
  return openState({ root, open, policy, gate }, memo);
}

/** What a state is made of: the pull requests and the two files of the default branch. */
interface OpenParts extends Pick<OpenState, "root" | "open" | "policy"> {
  /** The text of the gate config on the default branch; undefined without one. */
  readonly gate: string | undefined;
}

/** The state of `parts`: judges each head this clone holds, or takes it from `memo`. */
export function openState(
  { root, open, policy, gate }: OpenParts,
  memo: HeadMemo = new Map(),
): OpenState {
  const waiting = open.pulls.filter(({ draft }) => !draft);
  const base = commitAt(root, policy.base ?? DEFAULT_BASE);
  const known = new Map(memo);
  memo.clear();
  const judged = (pull: OpenPull) => {
    const key = `${pull.headSha} ${base ?? ""} ${String(pull.ticket?.number)} ${policy.branchPrefix}`;
    const head = known.get(key) ?? headOf(pull, policy, root);
    if (base !== null && typeof head === "object" && head !== null) memo.set(key, head);
    return head;
  };
  const heads = new Map(
    waiting.flatMap((pull) => {
      const head = judged(pull);
      return head === null ? [] : [[pull.number, head] as const];
    }),
  );
  const lacking = waiting.map(({ number }) => number).filter((number) => !heads.has(number));
  const fetchHeads = lacking.length === 0 ? null : fetchHeadsCommand(lacking, policy);
  return { root, open, policy, heads, emptyGroups: emptyGroupsOf(gate), fetchHeads };
}

/** The review queue of `state` on the day `on`. */
export function queueOf({ open, policy, heads, emptyGroups: groups }: OpenState, on: string) {
  return reviewQueue({ open, policy, on, heads, emptyGroups: groups });
}
