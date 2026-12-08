import {
  INSTALLED_PATH,
  InstalledError,
  detectRepo,
  onOneLine,
  parsePolicy,
  readInstalled,
} from "@aletha/core";
import type { FileStateName, InstalledManifest } from "@aletha/core";
import { readRepoFacts } from "../detect.ts";
import { inspect, subfolders } from "../setup/files.ts";
import { resolveInputs } from "../setup/inputs.ts";
import type { InitInputs, InitOptions } from "../setup/inputs.ts";
import { policyProblems } from "../setup/plan.ts";
import { POLICY_PATH, REPO_UNKNOWN } from "../setup/render.ts";
import { SKILLS, VERIFY_SKILL } from "../setup/steps.ts";
import { pathStates } from "./states.ts";
import type { PathState } from "./states.ts";

/** What `aletha update --check` prints, stdout before stderr, and its exit code. */
export interface UpdateResult {
  readonly code: 0 | 1;
  readonly out: readonly string[];
  readonly err: readonly string[];
}

const STATES: readonly FileStateName[] = [
  "current",
  "will be replaced",
  "changed locally",
  "deleted locally",
  "will be created",
];

const refused = (problems: readonly string[]): UpdateResult => ({
  code: 1,
  out: [],
  err: problems.map((problem) => `update: ${problem}`),
});

/** The manifest that is there (null for none), or the lines that refuse it. */
function readManifest(root: string): InstalledManifest | null | UpdateResult {
  const entry = inspect(root, INSTALLED_PATH);
  if (entry.kind === "absent") return null;
  if (entry.kind !== "file") {
    const problem = entry.kind === "blocked" ? entry.problem : `is a ${entry.kind}, not a file`;
    return refused([`${INSTALLED_PATH}: ${problem}`]);
  }
  try {
    return readInstalled(entry.text);
  } catch (error) {
    if (!(error instanceof InstalledError)) throw error;
    return refused(error.issues.map((issue) => `${INSTALLED_PATH}: ${onOneLine(issue)}`));
  }
}

/** The options as `init` takes them: each flag given, else the value the manifest records. */
function withRecorded(
  options: InitOptions,
  recorded: InstalledManifest["inputs"] | undefined,
): InitOptions {
  const cli = options.cli ?? recorded?.cli;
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
  return subfolders(root, SKILLS)
    .filter((name) => VERIFY_SKILL.test(name))
    .map(
      (name) =>
        `not updated: ${SKILLS}/${name}: written by the create-verification-skill skill for this repository, not copied from a template; to regenerate it run that skill, then ${cli} verify lint ${SKILLS}/${name} --require-verified`,
    );
}

function report(states: readonly PathState[], verifyLines: readonly string[]): UpdateResult {
  const counts = STATES.map(
    (state) => `${String(states.filter((item) => item.state === state).length)} ${state}`,
  );
  const behind = states.filter((item) => item.behind).map((item) => item.path);
  const last =
    behind.length === 0 ? "update: nothing is behind" : `update: behind: ${behind.join(", ")}`;
  return {
    code: behind.length === 0 ? 0 : 1,
    out: [
      ...states.map(({ state, path }) => `${state}: ${path}`),
      ...verifyLines,
      `update: ${counts.join(", ")}`,
      last,
    ],
    err: [],
  };
}

/**
 * The repository the policy renders with: the input, else the `board.repo` of the policy that is
 * there, as `init` keeps that policy without a known repository. Without either, the lines `init`
 * refuses the policy path with: `pass --repo` when it is absent, else the entry's problem or the
 * reader's issues.
 */
function policyRepo(root: string, inputs: InitInputs): string | readonly string[] {
  if (inputs.repo !== null) return inputs.repo;
  const problems = policyProblems(root, inputs);
  if (problems.length > 0) return problems;
  const entry = inspect(root, POLICY_PATH);
  if (entry.kind !== "file") return [`${POLICY_PATH}: ${REPO_UNKNOWN}`];
  return parsePolicy(JSON.parse(entry.text)).board.repo;
}

/**
 * `aletha update --check`: per file `init` writes from a template, whether it is behind what this
 * Aletha renders for the repository at `options.root`. Writes nothing; exit 1 when a path is
 * behind or the run is refused.
 */
export function runUpdate(options: InitOptions): UpdateResult {
  const root = options.root ?? ".";
  const manifest = readManifest(root);
  if (manifest !== null && "code" in manifest) return manifest;
  const inputs = inputsFor(options, root, manifest);
  if ("code" in inputs) return inputs;
  const repo = policyRepo(root, inputs);
  if (typeof repo !== "string") return refused(repo);
  const checked = pathStates(root, { ...inputs, repo }, manifest);
  if ("problems" in checked) return refused(checked.problems);
  return report(checked.states, verifySkillLines(root, inputs.cli));
}
