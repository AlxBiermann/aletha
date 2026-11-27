import { mkdirSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { squashCloseProblem, squashMergeOf } from "@aletha/core";
import type { CorrectionProposal, HistorySubject, ProposalPullRequest } from "@aletha/core";
import { makeCopyRoot } from "./propose-copy.ts";
import { FORMAT_HINT, bareGit, groupGit } from "./propose-git.ts";
import type { GitRunner } from "./propose-git.ts";
import type { Guard } from "./propose-run.ts";
import { CorrectFailure } from "./queue.ts";

/** A proposal whose `failsAt.commit` is a commit of a pull request, carried in a bundle. */
export interface PullRequestInput {
  readonly root: string;
  /** The proposal file as given, for the refusal's first line. */
  readonly file: string;
  readonly proposal: CorrectionProposal;
  readonly pullRequest: ProposalPullRequest;
}

/** A pull request commit `propose` accepted. */
export interface PullRequestCitation {
  /** The temporary bare repository the bundle was read into; it holds the cited commit. */
  readonly gitDir: string;
  /** What follows `cites <commit>` on the first output line, then the two `compare:` lines. */
  readonly lines: readonly string[];
}

/** `stdout` of `git <args>` trimmed; a failure refuses, naming the command and git's message. */
async function mustGit(read: GitRunner, args: readonly string[]): Promise<string> {
  const result = await read(args);
  if (result.status === 0) return result.stdout.trim();
  throw new CorrectFailure([
    `correct propose: \`git ${args.join(" ")}\` failed: ${result.stderr.trim()}`,
  ]);
}

/** Whether `ancestor` is `descendant` or one of its ancestors; refuses when git cannot tell. */
async function isAncestor(read: GitRunner, ancestor: string, descendant: string): Promise<boolean> {
  const result = await read(["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.status === 0 || result.status === 1) return result.status === 0;
  throw new CorrectFailure([
    `correct propose: \`git merge-base --is-ancestor ${ancestor} ${descendant}\` failed: ${result.stderr.trim()}`,
  ]);
}

/**
 * A new bare repository in a temp directory in `guard`'s keeping, of the object format of the
 * repository `repo` runs git in, that reads that repository's objects through
 * `objects/info/alternates` and writes its own: what it receives never reaches the repository.
 * No template, so no hooks.
 */
async function borrowingRepository(repo: GitRunner, guard: Guard): Promise<string> {
  const objects = await mustGit(repo, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "objects",
  ]);
  const format = await mustGit(repo, ["rev-parse", "--show-object-format"]);
  const gitDir = join(makeCopyRoot(guard), "pull-request.git");
  mkdirSync(gitDir);
  await mustGit(bareGit(gitDir, guard), [
    "init",
    "--quiet",
    "--bare",
    "--template=",
    `--object-format=${format}`,
  ]);
  writeFileSync(join(gitDir, "objects", "info", "alternates"), `${objects}\n`);
  return gitDir;
}

/** git's message on stderr in one line: no `error: ` prefixes, `full` shown as `shown`. */
function gitMessage(stderr: string, full: string, shown: string): string {
  return stderr
    .replaceAll(full, shown)
    .split("\n")
    .map((line) => line.replace(/^(?:error|fatal): /, "").trim())
    .filter((line) => line !== "")
    .join(" ");
}

/**
 * Reads the bundle `shown` (repo-relative; `full` is its absolute path) into the temporary
 * repository with plumbing only: `git bundle verify` (its prerequisites must be commits of the
 * repository) and `git bundle unbundle`, which writes its objects and prints its refs, setting
 * none. Returns the refs by name, or the problem.
 */
async function readBundle(
  read: GitRunner,
  full: string,
  shown: string,
): Promise<Map<string, string> | string> {
  const at = `failsAt.pullRequest.bundle: ${shown}`;
  // Not `--quiet`: it also silences the prerequisites a failing bundle lacks.
  const verify = await read(["bundle", "verify", full]);
  if (verify.status !== 0) {
    return `${at} does not verify: ${gitMessage(verify.stderr, full, shown)}`;
  }
  const unbundle = await read(["bundle", "unbundle", full]);
  if (unbundle.status !== 0) {
    return `${at} cannot be read: ${gitMessage(unbundle.stderr, full, shown)}`;
  }
  const refs = new Map<string, string>();
  for (const line of unbundle.stdout.split("\n")) {
    const [sha = "", name] = line.trim().split(" ");
    if (name !== undefined) refs.set(name, sha);
  }
  return refs;
}

/** Commits the cited one is checked against: `HEAD` of the repository and the bundle's ref. */
interface Tips {
  readonly head: string;
  readonly ref: string;
  readonly prHead: string;
}

/**
 * Why `commit` cannot be cited as a commit of the pull request, read in the temporary repository:
 * it is not the bundle's ref or one of its ancestors, it is an ancestor of `HEAD` (cite it without
 * `pullRequest`), or it shares no history with `HEAD`.
 */
async function commitProblem(read: GitRunner, commit: string, tips: Tips): Promise<string | null> {
  const at = `failsAt.commit: ${commit}`;
  const peeled = await read(["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
  if (
    peeled.status !== 0 ||
    peeled.stdout.trim() !== commit ||
    !(await isAncestor(read, commit, tips.prHead))
  ) {
    return `${at} is not ${tips.ref} of the bundle or one of its ancestors`;
  }
  if (await isAncestor(read, commit, tips.head)) {
    return `${at} is an ancestor of HEAD; cite it without failsAt.pullRequest`;
  }
  const base = await read(["merge-base", commit, tips.head]);
  if (base.status === 0) return null;
  if (base.status === 1) return `${at} shares no history with HEAD`;
  throw new CorrectFailure([
    `correct propose: \`git merge-base ${commit} HEAD\` failed: ${base.stderr.trim()}`,
  ]);
}

/**
 * The squash merge of the pull request on `HEAD`'s first-parent history of the repository `repo`
 * runs git in, and its problems: none there, or one that does not close the ticket of a review
 * record `failsAt.source`.
 */
async function squashMerge(
  repo: GitRunner,
  input: PullRequestInput,
): Promise<{ sha: string; problems: string[] }> {
  const log = await mustGit(repo, ["log", "--first-parent", "--format=%H%x00%s", "HEAD"]);
  const history: HistorySubject[] = log.split("\n").map((line) => {
    const [sha = "", subject = ""] = line.split("\0");
    return { sha, subject };
  });
  const { number } = input.pullRequest;
  const sha = squashMergeOf(number, history);
  if (sha === null) {
    const problem = `failsAt.pullRequest.number: no commit of HEAD's first-parent history has a subject ending in (#${String(number)}), as the pull request's squash merge would`;
    return { sha: "", problems: [problem] };
  }
  const message = await mustGit(repo, ["log", "-1", "--format=%B", sha]);
  const problem = squashCloseProblem(
    { number, merge: sha, message },
    input.proposal.failsAt.source,
  );
  return { sha, problems: problem === null ? [] : [problem] };
}

/** `path` as one shell word: as it is when it needs no quoting, else in single quotes. */
function shellWord(path: string): string {
  return /^[\w./@%+=:,-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

/** The problems of the bundle and the cited commit in it, and the bundle's head of the ref. */
async function bundleProblems(read: GitRunner, input: PullRequestInput, head: string) {
  const shown = posix.normalize(input.pullRequest.bundle);
  const ref = `refs/pull/${String(input.pullRequest.number)}/head`;
  const refs = await readBundle(read, join(input.root, shown), shown);
  if (typeof refs === "string") return { prHead: "", problems: [refs] };
  const prHead = refs.get(ref);
  if (prHead === undefined) {
    const held = refs.size === 0 ? "no ref" : [...refs.keys()].join(", ");
    return {
      prHead: "",
      problems: [`failsAt.pullRequest.bundle: ${shown} has no ${ref} (it holds ${held})`],
    };
  }
  const problem = await commitProblem(read, input.proposal.failsAt.commit, { head, ref, prHead });
  return { prHead, problems: problem === null ? [] : [problem] };
}

/**
 * Checks a pull request citation offline: the bundle verifies and holds `refs/pull/<n>/head`, the
 * cited commit is that head or an ancestor of it, not an ancestor of `HEAD` but sharing history
 * with it, and `HEAD`'s first-parent history holds the squash merge of `<n>` (closing the ticket
 * of a review record `failsAt.source`). The bundle is read into a temporary bare repository in
 * `guard`'s keeping, never into the repository; every git call is awaited in `guard.groups`.
 * Refuses with every problem and a `fix:` line.
 */
export async function citePullRequest(
  input: PullRequestInput,
  guard: Guard,
): Promise<PullRequestCitation> {
  const { root, file, proposal, pullRequest } = input;
  const repo = groupGit(root, guard);
  const head = await mustGit(repo, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const squash = await squashMerge(repo, input);
  const gitDir = await borrowingRepository(repo, guard);
  const bundle = await bundleProblems(bareGit(gitDir, guard), input, head);
  const problems = [...bundle.problems, ...squash.problems];
  const ref = `refs/pull/${String(pullRequest.number)}/head`;
  const shown = shellWord(posix.normalize(pullRequest.bundle));
  if (problems.length > 0) {
    throw new CorrectFailure([
      `correct propose: ${file}: ${proposal.class} refused; check not run`,
      ...problems.map((problem) => `  ${problem}`),
      `fix: cite a commit of the pull request that HEAD does not contain, carried in a bundle made in a temporary bare repository (git fetch <repository URL> <default branch>:base ${ref}:${ref}, then git bundle create ${shown} ${ref} ^base); the rules are in ${FORMAT_HINT}`,
    ]);
  }
  return {
    gitDir,
    lines: [
      `a commit of pull request #${String(pullRequest.number)} merged as ${squash.sha}, from ${shown} (head ${bundle.prHead})`,
      `compare: git bundle list-heads ${shown} ${ref}`,
      `compare: git ls-remote origin ${ref}`,
    ],
  };
}
