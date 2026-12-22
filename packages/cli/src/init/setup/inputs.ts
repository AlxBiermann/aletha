import { spawnSync } from "node:child_process";
import {
  PACKAGE_MANAGERS,
  STOP_HOOK_HARNESSES,
  githubRepo,
  isCliLine,
  isRepoName,
  presetsForStacks,
} from "@aletha/core";
import type {
  DetectedPackageManager,
  InitPreset,
  RepoDetection,
  RepoDetectionWithoutPackageJson,
  StopHookHarness,
} from "@aletha/core";
// A JSON import, as in `program.ts`: the promoted bundle inlines the version it pins.
import packageJson from "../../../package.json" with { type: "json" };
import { electronSetup } from "./electron.ts";
import type { ElectronSetup } from "./electron.ts";
import { verifySkills } from "./files.ts";

/** The options of `aletha init`, as typed. */
export interface InitOptions {
  readonly root?: string;
  readonly harness?: string;
  readonly repo?: string;
  readonly cli?: string;
}

/** What a root with `package.json` adds to the inputs: its package manager's lines and its values. */
interface JavaScriptInputs {
  /** The repository's ESLint, which runs the ratchet. */
  readonly eslint: string;
  /** The install of the gate workflow: from the lockfile, lifecycle scripts off. */
  readonly install: string;
  /** The script names of the root `package.json` and the prefix that runs one. */
  readonly scripts: { readonly names: readonly string[]; readonly run: string };
  readonly typescript: boolean;
  readonly presets: readonly InitPreset[];
  /** Where an Electron app keeps each process's code; null in any other repository. */
  readonly electron: ElectronSetup | null;
}

/** What the planners are given: the options, and the detection where an option is absent. */
export interface InitInputs {
  /** The Aletha CLI's command line in the repository, written into every file that calls it. */
  readonly cli: string;
  /**
   * Null on a root without `package.json`: no script rows, no ratchet, and a workflow without an
   * npm install step.
   */
  readonly javascript: JavaScriptInputs | null;
  /**
   * The command that installs the browser of the repository's proofs in the gate workflow: with a
   * `verify-<app>` skill in a root whose `package.json` names Playwright; else null.
   */
  readonly browsers: string | null;
  /** The names at the root, as the detection read them; the workflow's toolchain steps use them. */
  readonly rootEntries: readonly string[];
  readonly harnesses: readonly StopHookHarness[];
  /** `<owner>/<repo>` on GitHub, or null when neither `--repo` nor the remote `origin` names it. */
  readonly repo: string | null;
  readonly detection: RepoDetection | RepoDetectionWithoutPackageJson;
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
 * the remote of a repository that only contains `root` is not this folder's. The URL is read as
 * the repository's own config holds it, without a rewrite (`url.<base>.insteadOf`) of the user's.
 */
function originRepo(root: string): string | null {
  if (git(root, ["rev-parse", "--show-cdup"]) !== "") return null;
  const url = git(root, ["config", "--local", "--get", "remote.origin.url"]);
  const repo = url === null ? null : githubRepo(url);
  return repo === null ? null : `${repo.owner}/${repo.repo}`;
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
  if (cli !== undefined && !isCliLine(cli)) {
    problems.push(
      '--cli: must be the one line that runs the aletha CLI in this repository, such as "npx --yes aletha@<version>"',
    );
  }
  if (repo !== undefined && !isRepoName(repo)) {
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

/**
 * A version the release workflow publishes to npm (`tools/ci/release-version.mjs`): digits only,
 * `<major>.<minor>.<patch>`, without leading zeros, which semver and npm refuse. `0.0.0` is the
 * placeholder of an unreleased build, never published.
 */
const NPM_RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The command line that runs this aletha's npm release `version`, or undefined for no release. */
export function pinnedCli(version: string): string | undefined {
  return NPM_RELEASE.test(version) && version !== "0.0.0"
    ? `npx --yes aletha@${version}`
    : undefined;
}

/** The `--cli` help's default on a root without `package.json`: the pinned line, or why there is none. */
export function pinnedCliHelp(version: string = packageJson.version): string {
  const pinned = pinnedCli(version);
  return pinned === undefined
    ? `none, so required: this aletha (${version}) is no npm release to pin`
    : `\`${pinned}\``;
}

/** A root without `package.json` pins no `aletha`, and this aletha is no npm release to pin (#777). */
function cliRequired(version: string): string {
  return `--cli: no package.json here pins aletha, and this aletha (${version}) is no npm release to pin: pass the command line that runs it, such as --cli "npx --yes aletha@<release>"`;
}

/**
 * The CLI's command line, `--cli` or the default, and the JavaScript inputs of a root with
 * `package.json`. The default there is the package manager's; on a root without one it is this
 * aletha's npm release `version`, and `cli` is undefined when `version` is no release.
 */
function cliAndJavascript(
  option: string | undefined,
  source: InitSource,
  version: string,
): { readonly cli: string | undefined; readonly javascript: JavaScriptInputs | null } {
  const { root, detection, packageJson: manifest } = source;
  if (!detection.packageJson)
    return { cli: option?.trim() ?? pinnedCli(version), javascript: null };
  const manager = PACKAGE_MANAGERS[detection.packageManager.value];
  const presets = presetsForStacks(detection.stacks.map(({ value }) => value));
  return {
    cli: option?.trim() ?? `${manager.exec} aletha`,
    javascript: {
      eslint: `${manager.exec} eslint`,
      install: workflowInstall(detection.packageManager),
      scripts: { names: scriptNames(manifest), run: manager.run },
      typescript: detection.typescript.value,
      presets,
      electron: presets.includes("electron")
        ? electronSetup(root, manifest, detection.packageManager.value)
        : null,
    },
  };
}

const PLAYWRIGHT = ["playwright", "@playwright/test"];

/** Whether a parsed `package.json` depends on Playwright, whose command then runs in the root. */
function hasPlaywright(packageJson: unknown): boolean {
  if (typeof packageJson !== "object" || packageJson === null) return false;
  const lists: unknown[] = [
    Reflect.get(packageJson, "dependencies"),
    Reflect.get(packageJson, "devDependencies"),
  ];
  return lists.some(
    (list) =>
      typeof list === "object" &&
      list !== null &&
      PLAYWRIGHT.some((name) => Object.hasOwn(list, name)),
  );
}

/** `InitInputs.browsers`: the runner has no browser, and its libraries come with `--with-deps`. */
function browserInstall({ root, detection, packageJson: manifest }: InitSource): string | null {
  if (!detection.packageJson || verifySkills(root).length === 0) return null;
  if (!hasPlaywright(manifest)) return null;
  const { exec } = PACKAGE_MANAGERS[detection.packageManager.value];
  return `${exec} playwright install --with-deps --only-shell chromium`;
}

/** What `resolveInputs` reads besides the options. */
export interface InitSource {
  readonly root: string;
  readonly detection: RepoDetection | RepoDetectionWithoutPackageJson;
  /** The parsed root `package.json`; undefined without one. */
  readonly packageJson: unknown;
  /** The names of the root's entries, as the detection read them. */
  readonly entries: readonly string[];
}

/**
 * Joins the options with the detection. Problems, one line each: a `--harness` name that is no
 * stop-hook harness, a `--cli` that is blank or has more than one line, a `--repo` that is not
 * `<owner>/<repo>`, and no `--cli` on a root without `package.json` when `version`, the running
 * aletha's, is no npm release to pin. A repository name that is not known at all is no problem
 * here: the planner of the policy file refuses it only when that file has to be written.
 */
export function resolveInputs(
  options: InitOptions,
  source: InitSource,
  version: string = packageJson.version,
): { readonly inputs: InitInputs } | { readonly problems: readonly string[] } {
  const { root, detection, entries } = source;
  const named =
    options.harness === undefined
      ? { harnesses: detection.harnesses.map((harness): StopHookHarness => harness.value) }
      : namedHarnesses(options.harness);
  const { cli, javascript } = cliAndJavascript(options.cli, source, version);
  const problems = [
    ...("problems" in named ? named.problems : []),
    ...optionProblems(options),
    ...(cli === undefined ? [cliRequired(version)] : []),
  ];
  if ("problems" in named || cli === undefined || problems.length > 0) return { problems };
  return {
    inputs: {
      cli,
      javascript,
      browsers: browserInstall(source),
      rootEntries: entries,
      harnesses: named.harnesses,
      repo: options.repo ?? originRepo(root),
      detection,
    },
  };
}
