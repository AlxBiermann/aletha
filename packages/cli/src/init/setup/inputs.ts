import { spawnSync } from "node:child_process";
import { PACKAGE_MANAGERS, STOP_HOOK_HARNESSES } from "@aletha/core";
import type { DetectedPackageManager, RepoDetection, StopHookHarness } from "@aletha/core";

/** The options of `aletha init`, as typed. */
export interface InitOptions {
  readonly root?: string;
  readonly harness?: string;
  readonly repo?: string;
  readonly cli?: string;
}

/** What the planners are given: the options, and the detection where an option is absent. */
export interface InitInputs {
  /** The Aletha CLI's command line in the repository, written into every file that calls it. */
  readonly cli: string;
  /** The repository's ESLint. */
  readonly eslint: string;
  /** The prefix that runs a package script. */
  readonly run: string;
  /** The install of the gate workflow: from the lockfile, lifecycle scripts off. */
  readonly install: string;
  readonly harnesses: readonly StopHookHarness[];
  /** `<owner>/<repo>` on GitHub, or null when neither `--repo` nor the remote `origin` names it. */
  readonly repo: string | null;
  /** The script names of the root `package.json`. */
  readonly scripts: readonly string[];
  readonly detection: RepoDetection;
}

const GITHUB_REMOTE =
  /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

/** `<owner>/<repo>` of a GitHub remote URL in its https or ssh form; null for any other text. */
export function githubRepo(url: string): string | null {
  const match = GITHUB_REMOTE.exec(url.trim());
  return match === null ? null : `${match[1] ?? ""}/${match[2] ?? ""}`;
}

/** Runs git in `root` without inherited `GIT_*` variables; its trimmed stdout, null on failure. */
function git(root: string, args: readonly string[]): string | null {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env });
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * The GitHub repository of the remote `origin`, when `root` is the top folder of a git work tree:
 * the remote of a repository that only contains `root` is not this folder's.
 */
function originRepo(root: string): string | null {
  if (git(root, ["rev-parse", "--show-cdup"]) !== "") return null;
  const url = git(root, ["remote", "get-url", "origin"]);
  return url === null ? null : githubRepo(url);
}

function isHarness(name: string): name is StopHookHarness {
  return STOP_HOOK_HARNESSES.some((known) => known === name);
}

/** The harnesses `--harness` names, each once in the order given, or one problem per unknown name. */
function namedHarnesses(
  option: string,
): { readonly harnesses: StopHookHarness[] } | { readonly problems: string[] } {
  const names = [...new Set(option.split(",").map((name) => name.trim()))];
  const unknown = names.filter((name) => !isHarness(name));
  if (unknown.length > 0) {
    return {
      problems: unknown.map(
        (name) =>
          `--harness: ${JSON.stringify(name)} is no harness init wires; pass names from ${STOP_HOOK_HARNESSES.join(", ")}, separated by commas`,
      ),
    };
  }
  return { harnesses: names.filter(isHarness) };
}

/** The problems of a `--cli` or `--repo` value that no file could hold. */
function optionProblems(options: InitOptions): string[] {
  const problems: string[] = [];
  const { cli, repo } = options;
  if (cli !== undefined && (cli.trim() === "" || /[\n\r\u2028\u2029\0]/.test(cli))) {
    problems.push(
      '--cli: must be the one line that runs the aletha CLI in this repository, such as "npx aletha"',
    );
  }
  if (repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    problems.push("--repo: must be <owner>/<repo>, the repository's name on GitHub");
  }
  return problems;
}

/**
 * The install command of the gate workflow. Yarn 1 does not know Yarn 2's words, and is told by
 * the version of the `packageManager` field; pnpm and Yarn are not on the runner image, so
 * corepack provides them first.
 */
function workflowInstall(manager: DetectedPackageManager): string {
  const { install } = PACKAGE_MANAGERS[manager.value];
  if (manager.value === "pnpm") return `corepack enable && ${install}`;
  if (manager.value !== "yarn") return install;
  const yarn1 = manager.version?.startsWith("1.") === true;
  return `corepack enable && ${yarn1 ? "yarn install --frozen-lockfile --ignore-scripts" : install}`;
}

/** The names of the scripts of a parsed `package.json`; none when it has no `scripts` object. */
function scriptNames(packageJson: unknown): string[] {
  if (typeof packageJson !== "object" || packageJson === null) return [];
  if (!("scripts" in packageJson)) return [];
  const { scripts } = packageJson;
  return typeof scripts === "object" && scripts !== null ? Object.keys(scripts) : [];
}

/** What `resolveInputs` reads besides the options. */
export interface InitSource {
  readonly root: string;
  readonly detection: RepoDetection;
  /** The parsed root `package.json`. */
  readonly packageJson: unknown;
}

/**
 * Joins the options with the detection. Problems, one line each: a `--harness` name that is no
 * stop-hook harness, a `--cli` that is blank or has more than one line, a `--repo` that is not
 * `<owner>/<repo>`. A repository name that is not known at all is no problem here: the planner of
 * the policy file refuses it only when that file has to be written.
 */
export function resolveInputs(
  options: InitOptions,
  source: InitSource,
): { readonly inputs: InitInputs } | { readonly problems: readonly string[] } {
  const { root, detection, packageJson } = source;
  const named =
    options.harness === undefined
      ? { harnesses: detection.harnesses.map((harness): StopHookHarness => harness.value) }
      : namedHarnesses(options.harness);
  const problems = [...("problems" in named ? named.problems : []), ...optionProblems(options)];
  if ("problems" in named || problems.length > 0) return { problems };
  const manager = PACKAGE_MANAGERS[detection.packageManager.value];
  return {
    inputs: {
      cli: options.cli?.trim() ?? `${manager.exec} aletha`,
      eslint: `${manager.exec} eslint`,
      run: manager.run,
      install: workflowInstall(detection.packageManager),
      harnesses: named.harnesses,
      repo: options.repo ?? originRepo(root),
      scripts: scriptNames(packageJson),
      detection,
    },
  };
}
