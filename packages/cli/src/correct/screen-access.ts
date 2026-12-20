// The trusted opt-in of the private review-context capture (L-1, #1135): only the policy committed
// on `refs/remotes/origin/main` opts in, and only for its own repository, never in a proof run,
// the gate, CI or local task mode, and only with access to its decision model, which the shared
// non-sending check of the `decide` entry decides. Reads git objects and the work tree's policy;
// sends nothing. docs/architecture/correction-github.md, "Private review-context capture".
import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { DEFAULT_BASE, PolicyError, githubRepo, parsePolicy, protectedFiles } from "@aletha/core";
import type { Policy } from "@aletha/core";
import { decisionAccess } from "../decide/index.ts";
import { EVIDENCE_RUN_ENV } from "../evidence/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The environment names git keeps: where to find it, and where it may put temporary files. */
const KEPT = ["PATH", "SYSTEMROOT", "TMPDIR", "TEMP", "TMP"] as const;
/** An object id of a SHA-1 or SHA-256 repository. */
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** Bytes the committed policy may take; a larger one is no policy. */
const POLICY_CAP = 1_048_576;
/** `ls-tree -z -l` of the policy: a regular file, its blob and size, its path. */
const POLICY_ENTRY = /^(?:100644|100755) blob ([0-9a-f]+) +(\d+)\t([^\0]+)\0$/;

const OPT_IN = `opt in on main: a reviewed change to ${DEFAULT_POLICY_PATH} that names a decisionModel and lists the file in protectedPaths`;

/** Why a capture is refused before anything is requested, and how to go on; fixed texts. */
const REFUSED = {
  proof: ["inside a proof run", "capture from an ordinary shell, never from a proof"],
  gate: ["inside the gate", "capture from an ordinary shell, never from a gate check"],
  ci: ["in CI", "capture from an ordinary shell on your machine, never in CI"],
  tree: ["not in a git work tree", "run it inside the repository's work tree"],
  local: [
    `local task mode: the work tree has no ${DEFAULT_POLICY_PATH}`,
    "capture only in a tracked setup whose policy is committed on main",
  ],
  base: [`no ${DEFAULT_BASE}`, "fetch main first: git fetch origin main"],
  policy: [`no valid ${DEFAULT_POLICY_PATH} committed on ${DEFAULT_BASE}`, OPT_IN],
  unprotected: [`${DEFAULT_POLICY_PATH} is not in protectedPaths on ${DEFAULT_BASE}`, OPT_IN],
  tracker: ['local task mode: tracker.adapter is "local" on main', OPT_IN],
  model: [`no decisionModel in ${DEFAULT_POLICY_PATH} on ${DEFAULT_BASE}`, OPT_IN],
  changed: [
    `the work tree's decisionModel differs from the one on ${DEFAULT_BASE}`,
    `capture with the policy main has: git restore --source ${DEFAULT_BASE} ${DEFAULT_POLICY_PATH}`,
  ],
  origin: [
    "the origin remote is not the GitHub repository of the policy's board.repo",
    "capture in a clone of that repository",
  ],
  repo: [
    "--repo is not the repository of the policy's board.repo",
    "leave out --repo: a capture is always of the policy's own repository",
  ],
} as const;

/** One git call: its exit status (null: it could not run) and stdout. */
export type Git = (args: readonly string[]) => { readonly status: number | null; stdout: string };

/** What a capture may use: the repository, its git, and what the trusted policy says. */
export interface ScreenAccess {
  readonly top: string;
  readonly git: Git;
  /** `<owner>/<name>` of the trusted policy's `board.repo`, which `origin` names too. */
  readonly repo: string;
  readonly branchPrefix: string;
}

/** A refusal: the reason and the fix, both fixed texts that quote no input. */
export interface ScreenRefusal {
  readonly refused: string;
  readonly fix: string;
}

const refusal = ([refused, fix]: readonly [string, string]): ScreenRefusal => ({ refused, fix });

/**
 * Git in `cwd` without any inherited variable but the ones that find it, without system or global
 * config, replace refs, lazy fetches or transports.
 */
function gitIn(cwd: string, env: Env): Git {
  const kept: Record<string, string> = {};
  for (const name of KEPT) {
    const value = env[name];
    if (value !== undefined) kept[name] = value;
  }
  const gitEnv = {
    ...kept,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: devNull,
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
  };
  return (args) => {
    const options = ["--no-replace-objects", "-c", "safe.bareRepository=explicit"];
    const result = spawnSync("git", [...options, ...args], {
      cwd,
      env: gitEnv,
      encoding: "utf8",
      maxBuffer: 2 * POLICY_CAP,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { status: result.error === undefined ? result.status : null, stdout: result.stdout };
  };
}

const set = (value: string | undefined): boolean => value !== undefined && value !== "";

/** Why `env` is no place for a capture: a proof run, the gate or CI; null for an ordinary shell. */
function contextRefusal(env: Env): ScreenRefusal | null {
  if (set(env[EVIDENCE_RUN_ENV])) return refusal(REFUSED.proof);
  if (set(env.ALETHA_GATE_JUDGE) || set(env.ALETHA_GATE_ROOT)) return refusal(REFUSED.gate);
  const ci = env.CI?.toLowerCase();
  if (set(env.GITHUB_ACTIONS) || (set(ci) && ci !== "0" && ci !== "false")) {
    return refusal(REFUSED.ci);
  }
  return null;
}

/** The blob of the policy as a regular file of `commit` within `POLICY_CAP`; null otherwise. */
function policyBlob(git: Git, commit: string): string | null {
  const listing = git(["ls-tree", "-z", "-l", "--full-tree", commit, "--", DEFAULT_POLICY_PATH]);
  const [, blob = "", size = "", path = ""] = POLICY_ENTRY.exec(listing.stdout) ?? [];
  const entry = listing.status === 0 && path === DEFAULT_POLICY_PATH && OID.test(blob);
  return entry && Number(size) <= POLICY_CAP ? blob : null;
}

/** The policy committed at `DEFAULT_BASE`, read as git objects; a refusal when there is none. */
function basePolicy(git: Git): Policy | ScreenRefusal {
  const ref = git(["show-ref", "--verify", "--hash", DEFAULT_BASE]);
  const commit = ref.stdout.trim();
  if (ref.status !== 0 || !OID.test(commit)) return refusal(REFUSED.base);
  const blob = policyBlob(git, commit);
  if (blob === null) return refusal(REFUSED.policy);
  const text = git(["cat-file", "blob", blob]);
  if (text.status !== 0) return refusal(REFUSED.policy);
  try {
    return parsePolicy(JSON.parse(text.stdout));
  } catch (error) {
    if (error instanceof PolicyError || error instanceof SyntaxError) {
      return refusal(REFUSED.policy);
    }
    throw error;
  }
}

/** The same decision model: provider, model and, for a local one, its base URL. */
function sameModel(a: Policy["decisionModel"], b: Policy["decisionModel"]): boolean {
  if (a === undefined || b === undefined) return false;
  const baseUrl = (m: NonNullable<Policy["decisionModel"]>) => ("baseUrl" in m ? m.baseUrl : null);
  return a.provider === b.provider && a.model === b.model && baseUrl(a) === baseUrl(b);
}

/**
 * The trusted policy's repository when `origin` and `asked` (`--repo`, if given) both name it;
 * compared case-insensitively, as GitHub does.
 */
function boundRepo(git: Git, policy: Policy, asked: string | undefined): string | ScreenRefusal {
  const repo = policy.board?.repo ?? "";
  const url = git(["config", "--get", "remote.origin.url"]);
  const origin = url.status === 0 ? githubRepo(url.stdout.trim()) : null;
  const named = origin === null ? "" : `${origin.owner}/${origin.repo}`;
  if (repo === "" || named.toLowerCase() !== repo.toLowerCase()) return refusal(REFUSED.origin);
  if (asked !== undefined && asked.toLowerCase() !== repo.toLowerCase()) {
    return refusal(REFUSED.repo);
  }
  return named;
}

/** The trusted base policy of the work tree `top`, checked to opt in; or why it does not. */
function trustedPolicy(top: string, git: Git): Policy | ScreenRefusal {
  const policyFile = join(top, DEFAULT_POLICY_PATH);
  if (lstatSync(policyFile, { throwIfNoEntry: false }) === undefined) {
    return refusal(REFUSED.local);
  }
  const base = basePolicy(git);
  if ("refused" in base) return base;
  if (protectedFiles([DEFAULT_POLICY_PATH], base.protectedPaths).length === 0) {
    return refusal(REFUSED.unprotected);
  }
  if (base.tracker?.adapter === "local") return refusal(REFUSED.tracker);
  if (base.decisionModel === undefined) return refusal(REFUSED.model);
  const worked = readPolicyFile(policyFile);
  const own = "policy" in worked ? worked.policy.decisionModel : undefined;
  return sameModel(own, base.decisionModel) ? base : refusal(REFUSED.changed);
}

/**
 * Whether a capture may run from `cwd` in `env`, checked in this order before anything is
 * requested: no proof run, gate or CI; a git work tree with its own policy (else local task
 * mode); a valid policy committed on `DEFAULT_BASE` that protects itself, is not local task mode
 * and names a `decisionModel`; the same `decisionModel` in the work tree; `origin` and `--repo`
 * (`asked`) naming the policy's `board.repo`; and access to the model by `decisionAccess`, which
 * sends nothing, records nothing and, for a local provider, reads no hosted key.
 */
export function screenAccess(
  asked: string | undefined,
  cwd: string,
  env: Env,
): ScreenAccess | ScreenRefusal {
  const context = contextRefusal(env);
  if (context !== null) return context;
  const found = gitIn(cwd, env)(["rev-parse", "--show-toplevel"]);
  const top = found.stdout.trim();
  if (found.status !== 0 || top === "") return refusal(REFUSED.tree);
  const git = gitIn(top, env);
  const policy = trustedPolicy(top, git);
  if ("refused" in policy) return policy;
  const repo = boundRepo(git, policy, asked);
  if (typeof repo !== "string") return repo;
  const access = decisionAccess(policy, env);
  if ("skipped" in access) {
    return {
      refused: `decision model: ${access.skipped}`,
      fix: "check access with aletha decide doctor",
    };
  }
  return { top, git, repo, branchPrefix: policy.branchPrefix };
}
