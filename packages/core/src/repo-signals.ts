// K-1 maturity levels: the five signals read from the repository itself, for the criteria git and
// a GitHub snapshot say nothing about (docs/architecture/level-signals.md). Each is a pure
// function over the files of one tree and recognises the form the product's own planner or
// command writes; a repository that reaches the same effect another way is not recognised. A
// signal says that files are there, never that a setting is on: `SIGNAL_LIMITS` holds what each
// one does not show.
import { parseBaseline } from "./baseline.ts";
import { CORRECTIONS_PATH, isReservedClass, parseCorrectionQueue } from "./correction.ts";
import { GATE_CONFIG_PATH, parseGateConfig } from "./gate-config.ts";
import { STOP_HOOK_HARNESSES, stopHookPath, stopHookWired } from "./init-hooks.ts";
import type { StopHookHarness } from "./init-hooks.ts";
import { noText, none, oneLine, readJson, readWith, treeOf } from "./repo-signals-files.ts";
import type { RepoFiles, SignalResult, TextHash, Tree } from "./repo-signals-files.ts";
import { isVerifySignalPath, verifiedFeatures } from "./repo-signals-verify.ts";

export type { RepoFiles, SignalResult, TextHash } from "./repo-signals-files.ts";

/** The signals, in the order of the criteria they stand for in the level table. */
export const REPO_SIGNALS = [
  "verified-features",
  "ratchet-baseline",
  "stop-hooks",
  "gate-workflows",
  "enforced-classes",
] as const;

export type RepoSignal = (typeof REPO_SIGNALS)[number];

/** Per signal, one line: what a value above 0 does not show. */
export const SIGNAL_LIMITS: Readonly<Record<RepoSignal, string>> = {
  "verified-features":
    "does not show which revision of the app the recorded run drove, that the feature still passes, or that the command wrote the record (a record written by hand with the right hashes passes)",
  "ratchet-baseline":
    "does not show which rules or presets the ESLint config applies (it is code and is never run), that the row's command really reaches `aletha ratchet check`, or that the baseline came from a lint run of this tree",
  "stop-hooks":
    "does not show that anyone uses the harness, that it loads project hooks on a developer's machine (trust prompts, hooks switched off), that the command resolves there, or that a session was ever held by the gate",
  "gate-workflows":
    'does not show that a ruleset or branch protection requires the check runs (a repository setting, not a file: the criterion\'s word "required" is not proven), that Actions is enabled, or that the workflow ever ran or passed',
  "enforced-classes":
    "does not show that the named check exists, that it runs, or that it fails on the cited mistake; the prefixes gate:, ci: and hook: are a naming convention and are not compared with .aletha/gate.json, the workflows or the hook files",
};

const BASELINE_PATH = ".aletha/baseline.json";

/** The root file names of the ESLint config of baseline mode; `aletha init` writes the `.mjs`. */
const RATCHET_ESLINT_CONFIGS = ["js", "mjs", "cjs"].map(
  (ending) => `eslint.config.ratchet.${ending}`,
);

/** `ratchet check` as a command line holds it: the two words, blanks or the line's ends around. */
const RATCHET_CHECK = /(?:^|\s)ratchet check(?:\s|$)/;

/**
 * 1 when the three files of baseline mode are there, else 0: `.aletha/baseline.json` that
 * `parseBaseline` accepts, a root `eslint.config.ratchet.js`, `.mjs` or `.cjs` (it is code: only
 * its name is looked at), and `.aletha/gate.json` that `parseGateConfig` accepts with a check
 * whose `run` holds `ratchet check`.
 */
function ratchetBaseline(tree: Tree): SignalResult {
  const baseline = readJson(tree, BASELINE_PATH, parseBaseline);
  if (!baseline.ok) return none(baseline.detail);
  const config = RATCHET_ESLINT_CONFIGS.find((path) => tree.has(path));
  if (config === undefined) {
    return none(`no ${RATCHET_ESLINT_CONFIGS.join(", ")} in the repository root`);
  }
  const gate = readJson(tree, GATE_CONFIG_PATH, parseGateConfig);
  if (!gate.ok) return none(gate.detail);
  const row = gate.value.checks.find((check) => "run" in check && RATCHET_CHECK.test(check.run));
  if (row === undefined) {
    return none(`${GATE_CONFIG_PATH}: no check whose run holds "ratchet check"`);
  }
  const detail = `${BASELINE_PATH} is valid, ${config} exists, check "${row.id}" of ${GATE_CONFIG_PATH} runs ratchet check`;
  return { value: 1, detail };
}

/** Why the hook file of `harness` does not count, or null when it holds the stop command. */
function hookProblem(tree: Tree, harness: StopHookHarness): string | null {
  const path = stopHookPath(harness);
  const text = tree.text(path);
  if (text === undefined) return noText(tree, path);
  if (stopHookWired(harness, text)) return null;
  if (harness === "omp") {
    return `${path}: no STOP_COMMAND line whose string ends with " hook stop --harness omp"`;
  }
  const json = readJson(tree, path, (value) => value);
  if (!json.ok) return json.detail;
  return `${path}: no command in its stop list that ends with " hook stop --harness ${harness}"`;
}

/**
 * The number of harnesses of `STOP_HOOK_HARNESSES` whose hook file (`stopHookPath`) holds the stop
 * command as `planStopHook` writes it (`stopHookWired`). With none, the detail names the first
 * hook file the tree has and what was looked for in it.
 */
function stopHooks(tree: Tree): SignalResult {
  const wired = STOP_HOOK_HARNESSES.filter((harness) => hookProblem(tree, harness) === null);
  if (wired.length > 0) {
    const files = wired.map((harness) => `${harness} (${stopHookPath(harness)})`);
    return { value: wired.length, detail: `the stop command is wired for ${files.join(", ")}` };
  }
  const present = STOP_HOOK_HARNESSES.find((harness) => tree.has(stopHookPath(harness)));
  const files = STOP_HOOK_HARNESSES.map(stopHookPath).join(", ");
  const problem = present === undefined ? null : hookProblem(tree, present);
  return none(problem ?? `no hook file of a harness: ${files}`);
}

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
/** `pull_request` as a word of its own: not `pull_request_target`. */
const PULL_REQUEST_INLINE = /^on:.*(?<![\w-])pull_request(?![\w-])/;
const PULL_REQUEST_KEY = /^pull_request:(?:\s|$)/;
const RESULTS_FLAG = /\s--results(?:[\s=]|$)/;

/** True for a line that holds `gate <command>` and `--results`, each as words of their own. */
function gateCommand(command: string): (line: string) => boolean {
  const words = new RegExp(`(?:^|\\s)gate ${command}\\s`);
  return (line) => words.test(line) && RESULTS_FLAG.test(line);
}

/** What makes a workflow file the one `renderGateWorkflow` prints, each found on one line. */
const WORKFLOW_PARTS: readonly { name: string; on: (line: string) => boolean }[] = [
  {
    name: "a pull_request trigger",
    // A comment after the trigger is no trigger: `on: push # not pull_request`.
    on: (line) => {
      const code = line.replace(/\s#.*$/, "");
      return PULL_REQUEST_KEY.test(code) || PULL_REQUEST_INLINE.test(code);
    },
  },
  { name: 'a line with "gate run" and "--results"', on: gateCommand("run") },
  { name: 'a line with "gate publish" and "--results"', on: gateCommand("publish") },
];

/** The parts of `WORKFLOW_PARTS` the text lacks outside comment lines. No YAML is parsed. */
function missingParts(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("#"));
  return WORKFLOW_PARTS.filter(({ on }) => !lines.some(on)).map(({ name }) => name);
}

/** One workflow file judged; an unread one lacks every part. */
function judgeWorkflow(tree: Tree, path: string): { path: string; missing: readonly string[] } {
  const text = tree.text(path);
  const missing = text === undefined ? WORKFLOW_PARTS.map(({ name }) => name) : missingParts(text);
  return { path, missing };
}

/**
 * The number of files directly under `.github/workflows/` ending in `.yml` or `.yaml` that hold,
 * outside comment lines, a `pull_request` trigger and the two commands of the workflow
 * `renderGateWorkflow` prints: `gate run … --results` and `gate publish … --results`. With none,
 * the detail names the file that lacks the fewest parts, and those parts.
 */
function gateWorkflows(tree: Tree): SignalResult {
  const judged = tree.paths
    .filter((path) => WORKFLOW_FILE.test(path))
    .map((path) => judgeWorkflow(tree, path));
  const [first] = judged;
  if (first === undefined) return none("no workflow file .github/workflows/*.yml or *.yaml");
  const found = judged.filter(({ missing }) => missing.length === 0).map(({ path }) => path);
  if (found.length > 0) {
    const detail = `a pull_request trigger, "gate run --results" and "gate publish --results" in ${found.join(", ")}`;
    return { value: found.length, detail };
  }
  const closest = judged.reduce(
    (best, next) => (next.missing.length < best.missing.length ? next : best),
    first,
  );
  if (tree.text(closest.path) === undefined) return none(noText(tree, closest.path));
  const count = `the closest of ${String(judged.length)} workflow file(s) to the workflow \`aletha gate workflow\` prints`;
  return none(
    `${closest.path}: lacks ${closest.missing.join(" and ")} outside comment lines (${count})`,
  );
}

/** A word of a `rule` that names a gate check, a CI job or a hook: the prefix and a name. */
const ENFORCER_WORD = /^(?:gate|ci|hook):\S/;

/**
 * The number of classes in `.aletha/corrections.jsonl`, the reserved ones left out, with at least
 * one entry whose `rule` holds a blank-separated word that starts with `gate:`, `ci:` or `hook:`.
 * A queue `parseCorrectionQueue` refuses gives 0 and the detail names its first invalid line.
 */
function enforcedClasses(tree: Tree): SignalResult {
  const text = tree.text(CORRECTIONS_PATH);
  if (text === undefined) return none(noText(tree, CORRECTIONS_PATH));
  const queue = readWith(CORRECTIONS_PATH, () => parseCorrectionQueue(text));
  if (!queue.ok) return none(queue.detail);
  const enforced = queue.value.filter(
    (entry) =>
      !isReservedClass(entry.class) &&
      (entry.rule ?? "").split(/\s+/).some((word) => ENFORCER_WORD.test(word)),
  );
  const classes = [...new Set(enforced.map((entry) => entry.class))].sort();
  if (classes.length === 0) {
    return none(
      `${CORRECTIONS_PATH}: no class with a rule word that starts with gate:, ci: or hook: (${String(queue.value.length)} line(s))`,
    );
  }
  return {
    value: classes.length,
    detail: `${CORRECTIONS_PATH}: a gate:, ci: or hook: rule on ${classes.join(", ")}`,
  };
}

const FIXED_PATHS: ReadonlySet<string> = new Set([
  BASELINE_PATH,
  GATE_CONFIG_PATH,
  CORRECTIONS_PATH,
  ...STOP_HOOK_HARNESSES.map(stopHookPath),
]);

/**
 * The paths among `paths` whose text the signals need, in the order given, so the reader loads
 * only these: the baseline, the gate config, the correction queue, the four hook files, every
 * file directly under `.github/workflows/` ending in `.yml` or `.yaml`, and in every folder
 * `.agents/skills/<name>/` whose name matches `VERIFY_SKILL_NAME`: `app.mjs`, `drivers/*.mjs`,
 * `features/*.md` and `features/*.run.json`. The ESLint config of baseline mode is not among
 * them: only its name is looked at.
 */
export function signalPaths(paths: readonly string[]): string[] {
  return paths.filter(
    (path) => FIXED_PATHS.has(path) || WORKFLOW_FILE.test(path) || isVerifySignalPath(path),
  );
}

/** The longest `detail`: what a file holds (a status, a name, a message) cannot make it longer. */
const DETAIL_MAX = 600;

/**
 * A signal's result with its detail on one line of at most `DETAIL_MAX` characters; a cut never
 * leaves half a surrogate pair.
 */
function finish({ value, detail }: SignalResult): SignalResult {
  const line = oneLine(detail);
  if (line.length <= DETAIL_MAX) return { value, detail: line };
  const cut = line.slice(0, DETAIL_MAX - 1).replace(/[\ud800-\udbff]$/, "");
  return { value, detail: `${cut}…` };
}

/**
 * The five signals of the tree `files` lists. `sha256` hashes a text as the caller reads it, so a
 * file that is not valid UTF-8 does not match the hash a run record holds. Never throws for a file
 * that is missing, absent from `texts`, unreadable as its format or invalid by its schema: that
 * signal is 0 and its `detail` says why. Every `detail` is one line, cut after `DETAIL_MAX`
 * characters, also when a path or a file's content holds a line break.
 */
export function repoSignals(
  files: RepoFiles,
  sha256: TextHash,
): Readonly<Record<RepoSignal, SignalResult>> {
  const tree = treeOf(files);
  return {
    "verified-features": finish(verifiedFeatures(tree, sha256)),
    "ratchet-baseline": finish(ratchetBaseline(tree)),
    "stop-hooks": finish(stopHooks(tree)),
    "gate-workflows": finish(gateWorkflows(tree)),
    "enforced-classes": finish(enforcedClasses(tree)),
  };
}
