import {
  GATE_CONFIG_PATH,
  INSTALLED_PATH,
  InstalledError,
  detectRepo,
  onOneLine,
  parsePolicy,
  readInstalled,
} from "@aletha/core";
import type { InstalledManifest } from "@aletha/core";
// A JSON import, as in `program.ts`: the promoted bundle inlines the version it pins.
import packageJson from "../../../package.json" with { type: "json" };
import { readRepoFacts } from "../detect.ts";
import { SKILLS, inspect, verifySkills } from "../setup/files.ts";
import { pinnedCli, resolveInputs } from "../setup/inputs.ts";
import type { InitInputs, InitOptions } from "../setup/inputs.ts";
import { gateConfigProblems, policyProblems } from "../setup/plan.ts";
import { POLICY_PATH, REPO_UNKNOWN } from "../setup/render.ts";
import { pathStates } from "./states.ts";
import type { PathState } from "./states.ts";

/** What `aletha update` prints, stdout before stderr, and its exit code. */
export interface UpdateResult {
  readonly code: 0 | 1;
  readonly out: readonly string[];
  readonly err: readonly string[];
}

/** The manifest that is there: its text, and what it records. */
interface Installed {
  readonly text: string;
  readonly manifest: InstalledManifest;
}

/** What `update` read and rendered for a repository, before it writes anything. */
export interface UpdatePlan {
  readonly root: string;
  /** Null when the repository has no manifest. */
  readonly installed: Installed | null;
  /** The inputs the paths were rendered with, as the manifest records them. */
  readonly inputs: InstalledManifest["inputs"];
  /** Every path `init` writes from a template, in `init`'s report order. */
  readonly states: readonly PathState[];
  /** The `not updated:` line of each `verify-*` skill. */
  readonly verifyLines: readonly string[];
}

const refused = (problems: readonly string[]): UpdateResult => ({
  code: 1,
  out: [],
  err: problems.map((problem) => `update: ${problem}`),
});

/** The manifest that is there (null for none), or the lines that refuse it. */
function readManifest(root: string): Installed | null | UpdateResult {
  const entry = inspect(root, INSTALLED_PATH);
  if (entry.kind === "absent") return null;
  if (entry.kind !== "file") {
    const problem = entry.kind === "blocked" ? entry.problem : `is a ${entry.kind}, not a file`;
    return refused([`${INSTALLED_PATH}: ${problem}`]);
  }
  try {
    return { text: entry.text, manifest: readInstalled(entry.text) };
  } catch (error) {
    if (!(error instanceof InstalledError)) throw error;
    return refused(error.issues.map((issue) => `${INSTALLED_PATH}: ${onOneLine(issue)}`));
  }
}

/** Whether release `version` is newer than release `than`: major, minor and patch compared as numbers. */
function isNewer(version: string, than: string): boolean {
  const parts = version.split(".").map(Number);
  const others = than.split(".").map(Number);
  const at = parts.findIndex((part, index) => part !== others[index]);
  return at !== -1 && (parts[at] ?? 0) > (others[at] ?? 0);
}

/**
 * The recorded CLI line, moved to `version`, the running aletha's, when it is exactly
 * `npx --yes aletha@<release>` with an older npm release there; any other line, and every line
 * when `version` is no npm release, stays (#779). Pure.
 */
export function movedCli(recorded: string, version: string): string {
  const pinned = /^npx --yes aletha@(.+)$/.exec(recorded)?.[1];
  const running = pinnedCli(version);
  if (pinned === undefined || running === undefined || pinnedCli(pinned) !== recorded) {
    return recorded;
  }
  return isNewer(version, pinned) ? running : recorded;
}

/**
 * The options as `init` takes them: each flag given, else the value the manifest records, a pinned
 * aletha release moved to the running one.
 */
function withRecorded(
  options: InitOptions,
  recorded: InstalledManifest["inputs"] | undefined,
): InitOptions {
  const cli =
    options.cli ??
    (recorded === undefined ? undefined : movedCli(recorded.cli, packageJson.version));
  const repo = options.repo ?? recorded?.repo ?? undefined;
  return {
    ...(options.harness === undefined ? {} : { harness: options.harness }),
    ...(cli === undefined ? {} : { cli }),
    ...(repo === undefined ? {} : { repo }),
  };
}

/**
 * The inputs `init` would render with today: a flag given wins, else the value the manifest
 * records, else `init`'s default. The detection is read fresh; its refusals and those of the
 * inputs are `init`'s.
 */
function inputsFor(
  options: InitOptions,
  root: string,
  manifest: InstalledManifest | null,
): InitInputs | UpdateResult {
  const reading = readRepoFacts(root);
  const detected = "facts" in reading ? detectRepo(reading.facts) : reading;
  if (!("facts" in reading) || !("detection" in detected)) {
    return refused("problems" in detected ? detected.problems : []);
  }
  const recorded = manifest?.inputs;
  const resolved = resolveInputs(withRecorded(options, recorded), {
    root,
    detection: detected.detection,
    packageJson: reading.facts.packageJson?.json,
    entries: reading.facts.entries,
  });
  if ("problems" in resolved) return refused(resolved.problems);
  const { inputs } = resolved;
  if (options.harness !== undefined || recorded === undefined) return inputs;
  return { ...inputs, harnesses: recorded.harnesses };
}

/** One line per `verify-*` skill: written for the repository, so never rendered from a template. */
function verifySkillLines(root: string, cli: string): string[] {
  return verifySkills(root).map(
    (name) =>
      `not updated: ${SKILLS}/${name}: written by the create-verification-skill skill for this repository, not copied from a template; to regenerate it run that skill, then ${cli} verify lint ${SKILLS}/${name} --require-verified`,
  );
}

/**
 * The repository the policy renders with: the input, else the `board.repo` of the policy that is
 * there, as `init` keeps that policy without a known repository. Without either (no policy, or a
 * local-tracker policy without `board`), the lines `init` refuses the policy path with: `pass
 * --repo` when it names none, else the entry's problem or the reader's issues.
 */
function policyRepo(root: string, inputs: InitInputs): string | readonly string[] {
  if (inputs.repo !== null) return inputs.repo;
  const problems = policyProblems(root, inputs);
  if (problems.length > 0) return problems;
  const entry = inspect(root, POLICY_PATH);
  const repo = entry.kind === "file" ? parsePolicy(JSON.parse(entry.text)).board?.repo : undefined;
  return repo ?? [`${POLICY_PATH}: ${REPO_UNKNOWN}`];
}

/** The lines `init` refuses the gate config with, when it is one `update` keeps and has to read. */
function keptGateProblems(root: string, inputs: InitInputs, states: readonly PathState[]) {
  const kept = states.some(
    ({ path, state }) => path === GATE_CONFIG_PATH && state === "changed locally",
  );
  return kept ? gateConfigProblems(root, inputs) : [];
}

/**
 * Each path's state for `inputs`, or the lines that refuse the run: the paths' own refusals, then
 * those of a policy file that is there and of a changed gate config that `init` would refuse (one
 * that is no regular file is refused by `pathStates`).
 */
function statesFor(
  root: string,
  inputs: InitInputs,
  manifest: InstalledManifest | null,
): readonly PathState[] | UpdateResult {
  const checked = pathStates(root, inputs, manifest);
  const policyFile = inspect(root, POLICY_PATH).kind === "file";
  const problems = [
    ...("problems" in checked ? checked.problems : keptGateProblems(root, inputs, checked.states)),
    ...(policyFile ? policyProblems(root, inputs) : []),
  ];
  return "problems" in checked || problems.length > 0 ? refused(problems) : checked.states;
}

/**
 * Reads and renders, per file `init` writes from a template, where it stands against what this
 * Aletha renders for the repository at `options.root`, or the lines that refuse the run: `init`'s
 * lines wherever `init` refuses. Writes nothing.
 */
export function planUpdate(options: InitOptions): UpdatePlan | UpdateResult {
  const root = options.root ?? ".";
  const installed = readManifest(root);
  if (installed !== null && "code" in installed) return installed;
  const manifest = installed?.manifest ?? null;
  const inputs = inputsFor(options, root, manifest);
  if ("code" in inputs) return inputs;
  const repo = policyRepo(root, inputs);
  if (typeof repo !== "string") return refused(repo);
  const states = statesFor(root, { ...inputs, repo }, manifest);
  if ("code" in states) return states;
  const { cli, harnesses } = inputs;
  return {
    root,
    installed,
    inputs: { cli, harnesses, repo },
    states,
    verifyLines: verifySkillLines(root, cli),
  };
}
