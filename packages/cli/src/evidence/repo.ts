import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DEFAULT_BASE, branchPattern, isKeyed, issueFromBranch } from "@aletha/core";
import { LocalError, stateRoot } from "../local/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";

/** A refusal with its reason and next step; the command prints it and exits 1. */
export class EvidenceFailure extends Error {}

/**
 * The directory `aletha gate run` judges from, set by the runner for every check over any
 * inherited value (the working directory without `--root`). Under the gate its policy says what
 * a ticket branch is, as the judging tools' policy does for Stage 0's check.
 */
const GATE_JUDGE_ENV = "ALETHA_GATE_JUDGE";

/**
 * The judge's directory from `env`, or undefined outside the gate; a relative path is refused.
 * `evidence check` and `receipt check` pass it to `ticketBranch`.
 */
export function judgeRoot(env: NodeJS.ProcessEnv): string | undefined {
  const judge = env[GATE_JUDGE_ENV];
  if (judge === undefined || judge === "") return undefined;
  if (isAbsolute(judge)) return judge;
  throw new EvidenceFailure(
    `${GATE_JUDGE_ENV} must be an absolute path, got "${judge}"; aletha gate run sets it, outside the gate unset it`,
  );
}

/** Runs git in `cwd`; returns stdout or throws an `EvidenceFailure` with git's message. */
function git(args: readonly string[], cwd: string, input?: string): string {
  const result = spawnSync("git", args, {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw new EvidenceFailure(`cannot run git: ${result.error.message}`);
  if (result.status !== 0) {
    throw new EvidenceFailure(`\`git ${args.join(" ")}\` failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

/** Root of the git repository that contains `cwd`. */
function repoRoot(cwd: string): string {
  return git(["rev-parse", "--show-toplevel"], cwd).trim();
}

/** `git rev-parse --short HEAD` of the repo at `root`: the commit the evidence page names. */
export function shortHead(root: string): string {
  return git(["rev-parse", "--short", "HEAD"], root).trim();
}

/**
 * Current branch of the checkout at `cwd`. `GITHUB_HEAD_REF` names the PR branch only inside
 * GitHub Actions (`GITHUB_ACTIONS=true`), where the checkout is a detached head; elsewhere it is
 * ignored. `HEAD` when detached; any other git failure (no repository, no git) throws.
 */
function currentBranch(cwd: string, env: NodeJS.ProcessEnv): string {
  const headRef = env.GITHUB_HEAD_REF;
  if (env.GITHUB_ACTIONS === "true" && headRef) return headRef;
  // --short disambiguates a same-named tag as heads/<branch>, hiding the task prefix.
  const result = spawnSync("git", ["symbolic-ref", "--quiet", "HEAD"], {
    cwd,
    encoding: "utf8",
  });
  if (result.error) throw new EvidenceFailure(`cannot run git: ${result.error.message}`);
  // `--quiet`: exit 1 without a message means HEAD is detached, not a failure.
  if (result.status === 1 && result.stderr.trim() === "") return "HEAD";
  if (result.status !== 0) {
    throw new EvidenceFailure(`\`git symbolic-ref HEAD\` failed: ${result.stderr.trim()}`);
  }
  return result.stdout.trim().replace(/^refs\/heads\//, "");
}

/**
 * The policy in `dir`: `branchPrefix`, the prefix of every ticket branch, and the ref the change
 * key is measured against (`base`, else `DEFAULT_BASE`); a missing or invalid policy is an
 * `EvidenceFailure` with each problem, naming the file as `shown`.
 */
function policyOf(dir: string, shown = DEFAULT_POLICY_PATH) {
  const result = readPolicyFile(join(dir, DEFAULT_POLICY_PATH));
  if ("policy" in result) {
    const { branchPrefix, base, tracker } = result.policy;
    return {
      prefix: branchPrefix,
      base: base ?? DEFAULT_BASE,
      localTracker: tracker?.adapter === "local",
    };
  }
  throw new EvidenceFailure(
    [
      `the ticket branch prefix (branchPrefix) comes from ${shown}, which cannot be used:`,
      ...result.problems.map((problem) => `  ${problem}`),
      "fix the policy, then check it from the repo root: aletha policy check",
    ].join("\n"),
  );
}

/**
 * The path a message shows for the state-root-relative `path`: as is when the state root is the
 * work tree (`shownIn` undefined), else under the absolute folder `shownIn`, the local folder.
 */
export function shownPath(path: string, shownIn: string | undefined): string {
  return shownIn === undefined ? path : join(shownIn, path);
}

/**
 * The state root of the work tree whose top folder is `root` (docs/architecture/local-mode.md):
 * `root` itself, or its local folder; a relative `ALETHA_HOME` is an `EvidenceFailure`.
 */
function stateOf(root: string, env: NodeJS.ProcessEnv): string {
  try {
    return stateRoot(root, { env });
  } catch (error) {
    if (error instanceof LocalError) throw new EvidenceFailure(error.message);
    throw error;
  }
}

/** What `ticketBranch` names: the checkout's branch and where its ticket's files are. */
interface TicketBranch {
  /** The top folder of the work tree: what a proof runs in and the change key measures. */
  readonly root: string;
  /** The state root: `root`, or the local folder holding the bundle, lock and page. */
  readonly state: string;
  /** The local folder when it is the state root, for `shownPath`; undefined in the work tree. */
  readonly shownIn: string | undefined;
  readonly branch: string;
  readonly issue: number | null;
  readonly pattern: string;
  readonly base: string;
  /** Only the local tracker kept inside this checkout writes task status into the work tree. */
  readonly inTreeTracker: boolean;
}

/**
 * The ticket branch of the checkout at `cwd`: the repo root and its state root, the branch, the
 * issue of a `<branchPrefix><N>-…` branch (null on any other branch), that pattern for messages,
 * and the ref its change key is measured against (`base`). Both come from the state root's
 * `.aletha/policy.json`, or from the policy in `policyRoot` when a judge other than the checkout
 * decides what a ticket branch is (`evidence check` under the gate): a branch must not turn its
 * own check off by changing its prefix or its base.
 */
export function ticketBranch(
  cwd: string,
  env: NodeJS.ProcessEnv,
  policyRoot?: string,
): TicketBranch {
  const branch = currentBranch(cwd, env);
  const root = repoRoot(cwd);
  const state = stateOf(root, env);
  const shownIn = state === root ? undefined : state;
  const { prefix, base, localTracker } =
    policyRoot === undefined
      ? policyOf(state, shownPath(DEFAULT_POLICY_PATH, shownIn))
      : policyOf(policyRoot, join(policyRoot, DEFAULT_POLICY_PATH));
  const issue = issueFromBranch(branch, prefix);
  const inTreeTracker = state === root && localTracker;
  return {
    root,
    state,
    shownIn,
    branch,
    issue,
    pattern: branchPattern(prefix),
    base,
    inTreeTracker,
  };
}

/** File probes can fail in a system call or in Node's permission, size or directory checks. */
export function isFileError(error: unknown): boolean {
  if (!(error instanceof Error && "code" in error)) return false;
  return (
    "syscall" in error ||
    error.code === "ERR_ACCESS_DENIED" ||
    error.code === "ERR_FS_FILE_TOO_LARGE" ||
    error.code === "ERR_STRING_TOO_LONG" ||
    error.code === "ERR_FS_EISDIR"
  );
}

/** Inspect the entry itself, never a link's target. An inaccessible entry has no stats. */
export function entryStat(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (isFileError(error)) return undefined;
    throw error;
  }
}

function entryKind(path: string): "file" | "symlink" | "other" {
  const stat = entryStat(path);
  if (stat === undefined) return "other";
  if (stat.isSymbolicLink()) return "symlink";
  return stat.isFile() ? "file" : "other";
}

/**
 * sha256 over `path\0oid\n` for every tracked or untracked-but-not-ignored file that exists in the
 * repo at `root`, excluding every path no key covers (`isKeyed`: `.aletha/evidence/**` and
 * `.delos/receipts/**`), sorted by path. `oid` is the git blob id of the file as git would store
 * it (filters applied); for a symlink, the blob id of its target. Stage 0 computes no
 * `sourceHash` since #402; its change key leaves out the same paths (`keyedFiles`, #871).
 */
export function sourceHash(root: string): string {
  const listed = git(["ls-files", "-co", "--exclude-standard", "-z"], root)
    .split("\0")
    .filter((path) => path !== "" && isKeyed(path));
  const files: string[] = [];
  const links: string[] = [];
  for (const path of [...new Set(listed)].sort()) {
    const kind = entryKind(join(root, path));
    if (kind === "file") files.push(path);
    else if (kind === "symlink") links.push(path);
  }

  const oids = new Map<string, string>();
  if (files.length > 0) {
    const hashes = git(["hash-object", "--stdin-paths"], root, `${files.join("\n")}\n`)
      .split("\n")
      .filter((line) => line !== "");
    if (hashes.length !== files.length) {
      throw new EvidenceFailure(
        `git hash-object returned ${String(hashes.length)} ids for ${String(files.length)} files`,
      );
    }
    files.forEach((path, i) => oids.set(path, hashes[i] ?? ""));
  }
  for (const path of links) {
    oids.set(path, git(["hash-object", "--stdin"], root, readlinkSync(join(root, path))).trim());
  }

  const hash = createHash("sha256");
  for (const path of [...oids.keys()].sort()) hash.update(`${path}\0${oids.get(path) ?? ""}\n`);
  return hash.digest("hex");
}
