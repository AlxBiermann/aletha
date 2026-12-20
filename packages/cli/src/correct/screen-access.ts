// The trusted opt-in of the private review-context capture (L-1, #1135): only the policy committed
// on `refs/remotes/origin/main` opts in, and only for its own repository, never in a proof run,
// the gate, CI or local task mode, and only with access to its decision model, which the shared
// non-sending check of the `decide` entry decides. Reads git objects and the work tree's policy;
// sends nothing. docs/architecture/correction-github.md, "Private review-context capture".
import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_API_URL,
  DEFAULT_BASE,
  PolicyError,
  githubRepo,
  parsePolicy,
  protectedFiles,
} from "@aletha/core";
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
/** The branch whose history `collect` reads: its policy must opt in alike. */
const MAIN = "refs/heads/main";
/** Hosts an `--api-url` may name besides GitHub's own API: a local stub, never another server. */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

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
  invalid: [
    `the work tree's ${DEFAULT_POLICY_PATH} is not valid`,
    `check it from the work tree root: aletha policy check ${DEFAULT_POLICY_PATH}`,
  ],
  main: [
    `the decisionModel committed on ${MAIN} differs from the one on ${DEFAULT_BASE}`,
    `bring main up to date with origin/main, whose history collect reads, then capture again`,
  ],
  noMain: [
    `no valid ${DEFAULT_POLICY_PATH} committed on ${MAIN}`,
    `bring main up to date with origin/main, whose history collect reads, then capture again`,
  ],
  api: [
    "--api-url is not the GitHub API of the origin remote",
    "leave out --api-url: a capture asks https://api.github.com (a loopback stub only for tests)",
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

/**
 * The policy committed on the full ref `ref`, read as git objects: `"no ref"` when the ref names
 * no commit, `"no policy"` when that commit holds no valid policy as a regular file.
 */
function committedPolicy(git: Git, ref: string): Policy | "no ref" | "no policy" {
  const found = git(["show-ref", "--verify", "--hash", ref]);
  const commit = found.stdout.trim();
  if (found.status !== 0 || !OID.test(commit)) return "no ref";
  const blob = policyBlob(git, commit);
  const text = blob === null ? null : git(["cat-file", "blob", blob]);
  if (text?.status !== 0) return "no policy";
  try {
    return parsePolicy(JSON.parse(text.stdout));
  } catch (error) {
    if (error instanceof PolicyError || error instanceof SyntaxError) return "no policy";
    throw error;
  }
}

/** The same decision model: provider, model and, for a local one, its base URL. */
function sameModel(a: Policy["decisionModel"], b: Policy["decisionModel"]): boolean {
  if (a === undefined || b === undefined) return false;
  const baseUrl = (m: NonNullable<Policy["decisionModel"]>) => ("baseUrl" in m ? m.baseUrl : null);
  return a.provider === b.provider && a.model === b.model && baseUrl(a) === baseUrl(b);
}

/** What the caller asks a capture for: `--repo` (optional) and `--api-url`. */
export interface CaptureTarget {
  readonly repo?: string | undefined;
  readonly apiUrl: string;
}

/** Whether `apiUrl` is GitHub's API of a github.com `origin`, or a loopback stub. */
function originApi(apiUrl: string): boolean {
  const url = URL.parse(apiUrl);
  if (url?.username !== "" || url.password !== "") return false;
  if (LOOPBACK.has(url.hostname)) return true;
  return url.origin === new URL(DEFAULT_API_URL).origin && url.pathname === "/";
}

/**
 * The trusted policy's repository when `origin` and `--repo` (if given) both name it, compared
 * case-insensitively as GitHub does, and `--api-url` is that origin's API.
 */
function boundRepo(git: Git, policy: Policy, asked: CaptureTarget): string | ScreenRefusal {
  const repo = policy.board?.repo ?? "";
  const url = git(["config", "--get", "remote.origin.url"]);
  const origin = url.status === 0 ? githubRepo(url.stdout.trim()) : null;
  const named = origin === null ? "" : `${origin.owner}/${origin.repo}`;
  if (repo === "" || named.toLowerCase() !== repo.toLowerCase()) return refusal(REFUSED.origin);
  if (asked.repo !== undefined && asked.repo.toLowerCase() !== repo.toLowerCase()) {
    return refusal(REFUSED.repo);
  }
  return originApi(asked.apiUrl) ? named : refusal(REFUSED.api);
}

/** Why the policy on `DEFAULT_BASE` does not opt in; null when it does. */
function optInRefusal(base: Policy | "no ref" | "no policy"): ScreenRefusal | null {
  if (base === "no ref") return refusal(REFUSED.base);
  if (base === "no policy") return refusal(REFUSED.policy);
  if (protectedFiles([DEFAULT_POLICY_PATH], base.protectedPaths).length === 0) {
    return refusal(REFUSED.unprotected);
  }
  if (base.tracker?.adapter === "local") return refusal(REFUSED.tracker);
  return base.decisionModel === undefined ? refusal(REFUSED.model) : null;
}

/** The trusted base policy of the work tree `top`, checked to opt in; or why it does not. */
function trustedPolicy(top: string, git: Git): Policy | ScreenRefusal {
  const policyFile = join(top, DEFAULT_POLICY_PATH);
  if (lstatSync(policyFile, { throwIfNoEntry: false }) === undefined) {
    return refusal(REFUSED.local);
  }
  const base = committedPolicy(git, DEFAULT_BASE);
  const refused = optInRefusal(base);
  if (refused !== null || typeof base === "string") return refused ?? refusal(REFUSED.policy);
  const main = committedPolicy(git, MAIN);
  if (typeof main === "string") return refusal(REFUSED.noMain);
  if (!sameModel(main.decisionModel, base.decisionModel)) return refusal(REFUSED.main);
  const worked = readPolicyFile(policyFile);
  if (!("policy" in worked)) return refusal(REFUSED.invalid);
  return sameModel(worked.policy.decisionModel, base.decisionModel)
    ? base
    : refusal(REFUSED.changed);
}

/**
 * Whether a capture may run from `cwd` in `env`, checked in this order before anything is
 * requested: no proof run, gate or CI; a git work tree with its own policy (else local task
 * mode); a valid policy committed on `DEFAULT_BASE` that protects itself, is not local task mode
 * and names a `decisionModel`; the same `decisionModel` on `refs/heads/main`, whose history
 * `collect` reads, and in a valid work-tree policy; `origin` and `--repo` naming the policy's
 * `board.repo` and `--api-url` that origin's API (or a loopback stub); and access to the model
 * by `decisionAccess`, which sends nothing, records nothing and, for a local provider, reads no
 * hosted key.
 */
export function screenAccess(
  asked: CaptureTarget,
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
