// The trusted opt-in of the private review-context capture (L-1, #1135): only the policy committed
// on `refs/remotes/origin/main` opts in, and only for its own repository, never in a proof run,
// the gate, CI or local task mode, and only with access to its decision model, which the shared
// non-sending check of the `decide` entry decides. Reads git objects and the work tree's policy;
// sends nothing. docs/architecture/correction-github.md, "Private review-context capture".
// `trustedRepository` is the part without GitHub target or model access, shared with the private
// session input of L-4 (#1149, `transcript-input.ts`), which opts in with a local model only.
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import type { Stats } from "node:fs";
import { devNull } from "node:os";
import { dirname, join } from "node:path";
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
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";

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

/** A refusal: the reason and the fix, both fixed texts that quote no input. */
export interface ScreenRefusal {
  readonly refused: string;
  readonly fix: string;
}

/** A refusal's reason and fix. */
type Reason = readonly [string, string];

const refusal = ([refused, fix]: Reason): ScreenRefusal => ({ refused, fix });

/** What a caller of `trustedRepository` runs, and what its opt-in needs of the base policy. */
export interface TrustPurpose<P extends Policy> {
  /** How each fix names the caller's run: `capture`, `prepare`. */
  readonly verb: string;
  /** The fix of a base policy that does not opt in: what a reviewed change on main must say. */
  readonly optIn: string;
  /** The base policy as this caller's opt-in, by its `decisionModel`; or why it is none. */
  readonly opts: (base: Policy) => P | ScreenRefusal;
  /**
   * Why a base policy file that is no valid policy does not opt in, judged by its JSON value
   * (undefined when it is none); null leaves the refusal of an invalid policy.
   */
  readonly invalid?: (raw: unknown) => ScreenRefusal | null;
}

/** Why a trusted run is refused before anything private is read or requested, and how to go on. */
type Refusals = Readonly<
  Record<
    | "proof"
    | "gate"
    | "ci"
    | "tree"
    | "local"
    | "base"
    | "policy"
    | "unprotected"
    | "tracker"
    | "changed"
    | "invalid"
    | "main"
    | "noMain"
    | "origin",
    Reason
  >
>;

/** The refusals of a run of `verb` outside an ordinary shell or a work tree. */
const placeRefusals = (verb: string) =>
  ({
    proof: ["inside a proof run", `${verb} from an ordinary shell, never from a proof`],
    gate: ["inside the gate", `${verb} from an ordinary shell, never from a gate check`],
    ci: ["in CI", `${verb} from an ordinary shell on your machine, never in CI`],
    tree: ["not in a git work tree", "run it inside the repository's work tree"],
  }) as const satisfies Partial<Refusals>;

/** The refusals of a run of `verb`; a base policy that does not opt in is fixed by `optIn`. */
function refusals({ verb, optIn }: TrustPurpose<Policy>): Refusals {
  const again = `bring main up to date with origin/main, whose history collect reads, then ${verb} again`;
  return {
    ...placeRefusals(verb),
    local: [
      `local task mode: the work tree has no ${DEFAULT_POLICY_PATH}`,
      `${verb} only in a tracked setup whose policy is committed on main`,
    ],
    base: [`no ${DEFAULT_BASE}`, "fetch main first: git fetch origin main"],
    policy: [`no valid ${DEFAULT_POLICY_PATH} committed on ${DEFAULT_BASE}`, optIn],
    unprotected: [`${DEFAULT_POLICY_PATH} is not in protectedPaths on ${DEFAULT_BASE}`, optIn],
    tracker: ['local task mode: tracker.adapter is "local" on main', optIn],
    changed: [
      `the work tree's decisionModel differs from the one on ${DEFAULT_BASE}`,
      `${verb} with the policy main has: git restore --source ${DEFAULT_BASE} ${DEFAULT_POLICY_PATH}`,
    ],
    invalid: [
      `the work tree's ${DEFAULT_POLICY_PATH} is not valid`,
      `check it from the work tree root: aletha policy check ${DEFAULT_POLICY_PATH}`,
    ],
    main: [`the decisionModel committed on ${MAIN} differs from the one on ${DEFAULT_BASE}`, again],
    noMain: [`no valid ${DEFAULT_POLICY_PATH} committed on ${MAIN}`, again],
    origin: [
      "the origin remote is not the GitHub repository of the policy's board.repo",
      `${verb} in a clone of that repository`,
    ],
  };
}

/** The capture's opt-in: any `decisionModel`; access to it is checked last, by `decide`. */
const CAPTURE: TrustPurpose<Policy> = {
  verb: "capture",
  optIn: OPT_IN,
  opts: (base) =>
    base.decisionModel === undefined
      ? refusal([`no decisionModel in ${DEFAULT_POLICY_PATH} on ${DEFAULT_BASE}`, OPT_IN])
      : base,
};

/** The capture's own refusals of the GitHub target it is asked for. */
const TARGET = {
  api: [
    "--api-url is not the GitHub API of the origin remote",
    "leave out --api-url: a capture asks https://api.github.com (a loopback stub only for tests)",
  ],
  repo: [
    "--repo is not the repository of the policy's board.repo",
    "leave out --repo: a capture is always of the policy's own repository",
  ],
} as const;

/** One git call: its exit status (null: it could not run) and stdout. */
export type Git = (args: readonly string[]) => { readonly status: number | null; stdout: string };

/** Whether `error` is a failed file system call, which carries an error code (and a path). */
export const fsFailure = (error: unknown): boolean =>
  error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string";

/** At most `cap` bytes of `fd` up to its end; null once one more is there, read no further. */
export function boundedRead(fd: number, cap: number): Buffer | null {
  const buffer = Buffer.alloc(cap + 1);
  let size = 0;
  let read = -1;
  while (read !== 0 && size <= cap) {
    read = readSync(fd, buffer, size, buffer.length - size, null);
    size += read;
  }
  return size > cap ? null : buffer.subarray(0, size);
}

/** Opens `path` to read, never through a final link and never waiting on a pipe. */
export const openNoFollow = (path: string): number =>
  openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

/** What a capture may use: the repository, its git, and what the trusted policy says. */
export interface ScreenAccess {
  readonly top: string;
  readonly git: Git;
  /** `<owner>/<name>` of the trusted policy's `board.repo`, which `origin` names too. */
  readonly repo: string;
  readonly branchPrefix: string;
}

/**
 * Git in `cwd` without any inherited variable but the ones that find it, without system or global
 * config, replace refs, lazy fetches, transports or a file system monitor the repository names.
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
    let result: SpawnSyncReturns<string>;
    try {
      result = spawnSync("git", [...options, "-c", "core.fsmonitor=false", ...args], {
        cwd,
        env: gitEnv,
        encoding: "utf8",
        maxBuffer: 2 * POLICY_CAP,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      // Node refuses a folder or variable holding a NUL before running git; its message quotes it.
      if (!(error as NodeJS.ErrnoException).code?.startsWith("ERR_INVALID_ARG")) throw error;
      return { status: null, stdout: "" };
    }
    const ran = result.error === undefined;
    return { status: ran ? result.status : null, stdout: ran ? result.stdout : "" };
  };
}

const set = (value: string | undefined): boolean => value !== undefined && value !== "";

/** Why `env` is no place for a private run: a proof run, the gate or CI; null for an ordinary shell. */
function contextRefusal(env: Env, texts: ReturnType<typeof placeRefusals>): ScreenRefusal | null {
  if (set(env[EVIDENCE_RUN_ENV])) return refusal(texts.proof);
  if (set(env.ALETHA_GATE_JUDGE) || set(env.ALETHA_GATE_ROOT)) return refusal(texts.gate);
  const ci = env.CI?.toLowerCase();
  if (set(env.GITHUB_ACTIONS) || (set(ci) && ci !== "0" && ci !== "false")) {
    return refusal(texts.ci);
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

/** The JSON value of `text`, undefined when it is none. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** `raw` as a valid policy; null when it is none. */
function policyOf(raw: unknown): Policy | null {
  try {
    return parsePolicy(raw);
  } catch (error) {
    if (error instanceof PolicyError) return null;
    throw error;
  }
}

/** A committed policy file: its JSON value (undefined: none) and that as a policy (null: none). */
interface Committed {
  readonly raw: unknown;
  readonly policy: Policy | null;
}

/**
 * The policy committed on the full ref `ref`, read as git objects: `"no ref"` when the ref names
 * no commit; a null `policy` when that commit holds no valid policy as a regular file.
 */
function committedPolicy(git: Git, ref: string): Committed | "no ref" {
  const found = git(["show-ref", "--verify", "--hash", ref]);
  const commit = found.stdout.trim();
  if (found.status !== 0 || !OID.test(commit)) return "no ref";
  const blob = policyBlob(git, commit);
  const text = blob === null ? null : git(["cat-file", "blob", blob]);
  if (text?.status !== 0) return { raw: undefined, policy: null };
  const raw = jsonOf(text.stdout);
  return { raw, policy: policyOf(raw) };
}

/** Whether `entry` is a regular file with one name, so no alias of another file. */
const plainFile = (entry: Stats): boolean => entry.isFile() && entry.nlink === 1;

/**
 * The work tree's policy, read only as `.aletha/policy.json` in a folder that is no link, never
 * opened unless `entry` (its `lstat`) is a regular file with one name, then opened without
 * following a link as that same file within `POLICY_CAP`, so never through an alias of another
 * file; null when it is not that or no valid policy.
 */
function workTreePolicy(top: string, entry: Stats): Policy | null {
  const folder = lstatSync(join(top, dirname(DEFAULT_POLICY_PATH)), { throwIfNoEntry: false });
  if (folder?.isDirectory() !== true || !plainFile(entry)) return null;
  const fd = openNoFollow(join(top, DEFAULT_POLICY_PATH));
  try {
    const opened = fstatSync(fd);
    const same = plainFile(opened) && opened.dev === entry.dev && opened.ino === entry.ino;
    const bytes = same ? boundedRead(fd, POLICY_CAP) : null;
    return bytes === null ? null : policyOf(jsonOf(bytes.toString("utf8")));
  } finally {
    closeSync(fd);
  }
}

/** `read()`, or null when a file system call of it fails. */
function unlessFailed<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (!fsFailure(error)) throw error;
    return null;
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
 * `<owner>/<name>` as `origin` names it when that is the policy's `board.repo`, compared
 * case-insensitively as GitHub does; null otherwise.
 */
function originRepo(git: Git, policy: Policy): string | null {
  const repo = policy.board?.repo ?? "";
  const url = git(["config", "--get", "remote.origin.url"]);
  const origin = url.status === 0 ? githubRepo(url.stdout.trim()) : null;
  const named = origin === null ? "" : `${origin.owner}/${origin.repo}`;
  return repo !== "" && named.toLowerCase() === repo.toLowerCase() ? named : null;
}

/** Whether `policy` lists its own file in `protectedPaths`; a pattern too large to match does not. */
function protectsItself(policy: Policy): boolean {
  try {
    return protectedFiles([DEFAULT_POLICY_PATH], policy.protectedPaths).length > 0;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) return false;
    throw error;
  }
}

/** The policy on `DEFAULT_BASE` as the opt-in of `purpose`; or why it is none. */
function optedIn<P extends Policy>(
  base: Committed | "no ref",
  purpose: TrustPurpose<P>,
  texts: Refusals,
): P | ScreenRefusal {
  if (base === "no ref") return refusal(texts.base);
  const { raw, policy } = base;
  if (policy === null) return purpose.invalid?.(raw) ?? refusal(texts.policy);
  if (!protectsItself(policy)) return refusal(texts.unprotected);
  if (policy.tracker?.adapter === "local") return refusal(texts.tracker);
  return purpose.opts(policy);
}

/** The checked base policy and the work tree's own. */
interface TrustedPolicies<P extends Policy> {
  /** The policy committed on `DEFAULT_BASE`, checked to opt in to the caller's purpose. */
  readonly policy: P;
  /** The work tree's policy, read without following an alias, with the same `decisionModel`. */
  readonly workTree: Policy;
}

/** The trusted base policy of the work tree `top`, checked to opt in; or why it does not. */
function trustedPolicy<P extends Policy>(
  top: string,
  git: Git,
  purpose: TrustPurpose<P>,
  texts: Refusals,
): TrustedPolicies<P> | ScreenRefusal {
  const policyFile = join(top, DEFAULT_POLICY_PATH);
  const present = unlessFailed(() => lstatSync(policyFile, { throwIfNoEntry: false }));
  if (present === null) return refusal(texts.invalid);
  if (present === undefined) return refusal(texts.local);
  const base = optedIn(committedPolicy(git, DEFAULT_BASE), purpose, texts);
  if ("refused" in base) return base;
  const main = committedPolicy(git, MAIN);
  if (main === "no ref" || main.policy === null) return refusal(texts.noMain);
  if (!sameModel(main.policy.decisionModel, base.decisionModel)) return refusal(texts.main);
  const workTree = unlessFailed(() => workTreePolicy(top, present));
  if (workTree === null) return refusal(texts.invalid);
  const same = sameModel(workTree.decisionModel, base.decisionModel);
  return same ? { policy: base, workTree } : refusal(texts.changed);
}

/** What a trusted run may rely on: its work tree, git there, the checked policies, origin. */
export interface TrustedRepository<P extends Policy> extends TrustedPolicies<P> {
  readonly top: string;
  readonly git: Git;
  /** `<owner>/<name>` of the policy's `board.repo` as the `origin` remote names it. */
  readonly repo: string;
}

/**
 * The work tree around `cwd` with its git, for a private run of `verb` in `env`: no proof run,
 * gate or CI, checked before git runs. It reads no policy, so it says nothing about an opt-in.
 */
export function privateWorkTree(
  cwd: string,
  env: Env,
  verb: string,
): { readonly top: string; readonly git: Git } | ScreenRefusal {
  const texts = placeRefusals(verb);
  const context = contextRefusal(env, texts);
  if (context !== null) return context;
  const found = gitIn(cwd, env)(["rev-parse", "--show-toplevel"]);
  // Only git's line end goes: a folder name may end in a space, and a trimmed one is another.
  const top = found.stdout.endsWith("\n") ? found.stdout.slice(0, -1) : found.stdout;
  if (found.status !== 0 || top === "") return refusal(texts.tree);
  return { top, git: gitIn(top, env) };
}

/**
 * Whether a private run of `purpose` may start from `cwd` in `env`, checked in this order before
 * anything private is read or requested: no proof run, gate or CI; a git work tree with its own
 * policy (else local task mode); a valid policy committed on `DEFAULT_BASE` that protects itself,
 * is not local task mode and whose `decisionModel` opts in to `purpose`; the same
 * `decisionModel` on `refs/heads/main`, whose history `collect` reads, and in a valid work-tree
 * policy; an `origin` naming the policy's `board.repo`. Reads git objects, the repository's own
 * git config and the work tree's policy; no hosted key, no credential, no network.
 */
export function trustedRepository<P extends Policy>(
  cwd: string,
  env: Env,
  purpose: TrustPurpose<P>,
): TrustedRepository<P> | ScreenRefusal {
  const texts = refusals(purpose);
  const place = privateWorkTree(cwd, env, purpose.verb);
  if ("refused" in place) return place;
  const { top, git } = place;
  const policies = trustedPolicy(top, git, purpose, texts);
  if ("refused" in policies) return policies;
  const repo = originRepo(git, policies.policy);
  return repo === null ? refusal(texts.origin) : { top, git, repo, ...policies };
}

/** The opt-in of screening a collection: the capture's, whose text it may send. */
const SCREENING: TrustPurpose<Policy> = { ...CAPTURE, verb: "screen" };

/**
 * The trusted policy a `correct collect` in `cwd` may ask its decision model with, or null when it
 * may not: `trustedRepository` with any `decisionModel`, then access to that model
 * (`decisionAccess`, which sends nothing). Null is no fault: the collection then does what it does
 * without a decision model.
 */
export function screeningPolicy(cwd: string, env: Env): Policy | null {
  const trusted = trustedRepository(cwd, env, SCREENING);
  if ("refused" in trusted || "skipped" in decisionAccess(trusted.policy, env)) return null;
  return trusted.policy;
}

/**
 * Whether a capture may run from `cwd` in `env`, checked in this order before anything is
 * requested: `trustedRepository` with any `decisionModel`; `--repo` naming the policy's
 * `board.repo` and `--api-url` that origin's API (or a loopback stub); and access to the model
 * by `decisionAccess`, which sends nothing, records nothing and, for a local provider, reads no
 * hosted key.
 */
export function screenAccess(
  asked: CaptureTarget,
  cwd: string,
  env: Env,
): ScreenAccess | ScreenRefusal {
  const trusted = trustedRepository(cwd, env, CAPTURE);
  if ("refused" in trusted) return trusted;
  const { top, git, policy, repo } = trusted;
  if (asked.repo !== undefined && asked.repo.toLowerCase() !== repo.toLowerCase()) {
    return refusal(TARGET.repo);
  }
  if (!originApi(asked.apiUrl)) return refusal(TARGET.api);
  const access = decisionAccess(policy, env);
  if ("skipped" in access) {
    return {
      refused: `decision model: ${access.skipped}`,
      fix: "check access with aletha decide doctor",
    };
  }
  return { top, git, repo, branchPrefix: policy.branchPrefix };
}
