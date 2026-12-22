// The git side of `aletha factory revert`: a clone of its own at the default branch's fresh tip, the
// revert commit and its branch (docs/architecture/factory.md, "The revert command"). The checkout
// the command runs in is only read.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeRows, githubRepo, revertBranch, revertsLine } from "@aletha/core";
import type { ChangeRow } from "@aletha/core";
import { readFirstParentLog } from "../metrics/index.ts";
import { FactoryFailure, gitOut, gitRun } from "./config.ts";
import type { FactoryContext } from "./config.ts";

/** The clone. */
export interface Bench {
  readonly dir: string;
  readonly env: NodeJS.ProcessEnv;
  /** The default branch's tip on the remote, checked out. */
  readonly tip: string;
}

/** Where the clone fetches from and pushes to. */
interface Remote {
  /** `<owner>/<name>` the API calls go to. */
  readonly repo: string;
  readonly branch: string;
  readonly token: string;
}

/**
 * The environment of git for `url`. The token travels as a header in the environment, so no process
 * list, config file or message shows it, and only to the GitHub server over https.
 */
function gitEnvironment(url: string, token: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const quiet = { ...env, GIT_TERMINAL_PROMPT: "0" };
  const server = URL.parse(env.GITHUB_SERVER_URL ?? "https://github.com");
  const target = URL.parse(url);
  if (target?.protocol !== "https:" || target.origin !== server?.origin) return quiet;
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    ...quiet,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${target.origin}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

/** The URL of `origin`; refused when it names another repository than the API calls go to. */
function originOf({ cwd, env }: Pick<FactoryContext, "cwd" | "env">, repo: string): string {
  const url = gitOut(["remote", "get-url", "origin"], cwd, env).trim();
  const named = githubRepo(url);
  const same =
    named === null || `${named.owner}/${named.repo}`.toLowerCase() === repo.toLowerCase();
  if (same) return url;
  throw new FactoryFailure(`factory revert: the origin remote is not ${repo}`);
}

/** Clones the checkout and brings the clone to the remote's default branch. */
function prepare(dir: string, context: Pick<FactoryContext, "cwd" | "env">, remote: Remote): Bench {
  const url = originOf(context, remote.repo);
  const env = gitEnvironment(url, remote.token, context.env);
  gitOut(["clone", "-q", "--shared", "--no-checkout", "--no-tags", context.cwd, dir], dir, env);
  gitOut(["remote", "set-url", "origin", url], dir, env);
  return { dir, env, tip: checkoutTip({ dir, env }, remote.branch) };
}

/** Fetches the remote's `branch` and checks its tip out; the tip. */
export function checkoutTip({ dir, env }: Omit<Bench, "tip">, branch: string): string {
  const tracking = `refs/remotes/origin/${branch}`;
  const refspec = `+refs/heads/${branch}:${tracking}`;
  gitOut(["fetch", "-q", "--no-tags", "origin", refspec], dir, env);
  gitOut(["checkout", "-q", "--detach", tracking], dir, env);
  return gitOut(["rev-parse", "HEAD"], dir, env).trim();
}

/** Runs `work` in a fresh clone, which is removed afterwards. */
export async function withBench<T>(
  context: Pick<FactoryContext, "cwd" | "env">,
  remote: Remote,
  work: (bench: Bench) => Promise<T>,
): Promise<T> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-revert-")));
  try {
    return await work(prepare(dir, context, remote));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** A change of the main line with its subject and the files it touched. */
export interface Landed extends ChangeRow {
  readonly subject: string;
  readonly files: readonly string[];
}

/** The first-parent changes up to the tip, oldest first, without the root commit. */
export function landedChanges({ dir, tip }: Bench): Landed[] {
  const commits = readFirstParentLog(tip, dir);
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  return changeRows(commits, () => null).map((row) => {
    const commit = bySha.get(row.commit);
    const { changedPaths = [], removedPaths = [], typeChangedPaths = [] } = commit ?? {};
    const files = [...changedPaths, ...removedPaths, ...typeChangedPaths];
    return { ...row, subject: commit?.subject ?? "", files };
  });
}

const IDENTITY = [
  "-c",
  "user.name=aletha factory",
  "-c",
  "user.email=factory@aletha.invalid",
  "-c",
  "commit.gpgsign=false",
] as const;

/** Commits the revert of `commit` on the tip; its id, or null when it does not apply cleanly. */
export function commitRevert({ dir, env }: Bench, commit: string, title: string): string | null {
  const parents = gitOut(["rev-list", "--parents", "-n", "1", commit], dir, env).trim().split(" ");
  // A merge commit is undone against the main line, its first parent.
  const mainline = parents.length > 2 ? ["-m", "1"] : [];
  if (!gitRun(["revert", "--no-commit", ...mainline, commit], dir, env).ok) return null;
  const message = ["-m", title, "-m", revertsLine(commit)];
  if (!gitRun([...IDENTITY, "commit", "-q", ...message], dir, env).ok) return null;
  return gitOut(["rev-parse", "HEAD"], dir, env).trim();
}

/** Pushes the clone's HEAD as the revert's new branch; why not when it cannot. */
export function pushRevert({ dir, env }: Bench, commit: string): string | null {
  const branch = revertBranch(commit);
  const ref = `refs/heads/${branch}`;
  if (gitOut(["ls-remote", "origin", ref], dir, env) !== "") {
    return `the branch ${branch} is there already`;
  }
  if (gitRun(["push", "-q", "origin", `HEAD:${ref}`], dir, env).ok) return null;
  return `the branch ${branch} could not be pushed; the token needs write access to Contents`;
}
