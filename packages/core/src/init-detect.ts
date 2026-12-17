import { z } from "zod";
import { BUILD_TOOL_ROWS, buildToolRow } from "./build-tool-rows.ts";
import type { DefaultRow } from "./build-tool-rows.ts";
import type { InitialBuildCheck } from "./init-gate.ts";

/**
 * Detection for `aletha init` (J1 step 1): what a repository is, decided from what the caller read
 * at its root. This module reads no file; `packages/cli/src/init/detect.ts` does the reading.
 * Every rule is a table below, one row per answer, checked in order. Each detected value carries
 * the fact it rests on; what the facts do not decide is a problem that names its fix, never a
 * guess.
 */

/** What the caller read at a repository's root. */
export interface RepoFacts {
  /** The names of the root's entries, whatever their kind (file, folder, link). */
  readonly entries: readonly string[];
  /** The names of the regular files in the root's folder `.github/workflows/`. */
  readonly workflows: readonly string[];
  /** The root `package.json` as parsed JSON, or null when the root has none. */
  readonly packageJson: { readonly json: unknown } | null;
}

/** One detected value and the fact it rests on, in the words `init detect` prints; null: none. */
export interface Detected<T> {
  readonly value: T;
  readonly fact: string | null;
}

/** The package manager, and the version its `packageManager` field names. */
export interface DetectedPackageManager extends Detected<PackageManagerName> {
  /**
   * The text between `@` and any `+hash` of the field; null from a lockfile or a bare name. The
   * `yarn` row of `PACKAGE_MANAGERS` is Yarn 2 and later: a planner can tell Yarn 1 by this.
   */
  readonly version: string | null;
}

/** The package managers `init` knows, in the order their lockfiles are looked for. */
const PACKAGE_MANAGER_NAMES = ["pnpm", "npm", "yarn", "bun"] as const;
export type PackageManagerName = (typeof PACKAGE_MANAGER_NAMES)[number];

/** One package manager: how it is recognised and what `init` writes into files for it. */
export interface PackageManager {
  /** The lockfiles at a root that name this manager, the first found being the fact. */
  readonly lockfiles: readonly string[];
  /** The prefix that runs a package script: `<run> build`. */
  readonly run: string;
  /** The prefix that runs an installed binary: `<exec> aletha`. */
  readonly exec: string;
  /** The install from the lockfile alone, with lifecycle scripts off. */
  readonly install: string;
}

/**
 * The package manager table. `yarn` is Yarn 2 and later: Yarn 1 has neither `--immutable` nor
 * `--mode=skip-build` (its words are `--frozen-lockfile --ignore-scripts`), and `yarn.lock` alone
 * does not tell the two apart.
 */
export const PACKAGE_MANAGERS: Readonly<Record<PackageManagerName, PackageManager>> = {
  pnpm: {
    lockfiles: ["pnpm-lock.yaml"],
    run: "pnpm run",
    exec: "pnpm exec",
    install: "pnpm install --frozen-lockfile --ignore-scripts",
  },
  npm: {
    lockfiles: ["package-lock.json", "npm-shrinkwrap.json"],
    run: "npm run",
    exec: "npx",
    install: "npm ci --ignore-scripts",
  },
  yarn: {
    lockfiles: ["yarn.lock"],
    run: "yarn run",
    exec: "yarn",
    install: "yarn install --immutable --mode=skip-build",
  },
  bun: {
    lockfiles: ["bun.lock", "bun.lockb"],
    run: "bun run",
    exec: "bunx",
    install: "bun install --frozen-lockfile --ignore-scripts",
  },
};

/** The build tools `init detect` knows, in the order they are checked. */
const BUILD_TOOL_NAMES = [
  "maven",
  "gradle",
  "cargo",
  "uv",
  "poetry",
  "pip",
  "composer",
  "go",
] as const;
export type BuildToolName = (typeof BUILD_TOOL_NAMES)[number];

/** One build tool: how it is recognised by the names of a root's entries alone. */
interface BuildTool {
  /** The root entries that show this tool, the first found being the fact. */
  readonly files: readonly string[];
  /** The manifest that must sit next to a lockfile in `files`; null: `files` are manifests. */
  readonly beside: string | null;
  /** The tools found before it that make this row none: `pip` is Python without a lockfile. */
  readonly unless: readonly BuildToolName[];
}

/**
 * The build tool table. Two rows with the same `beside` are rival lockfiles of one manifest. Each
 * tool's row in the first `.aletha/gate.json` is in `build-tool-rows.ts`.
 */
const BUILD_TOOLS: Readonly<Record<BuildToolName, BuildTool>> = {
  maven: { files: ["pom.xml"], beside: null, unless: [] },
  gradle: {
    files: ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"],
    beside: null,
    unless: [],
  },
  cargo: { files: ["Cargo.toml"], beside: null, unless: [] },
  uv: { files: ["uv.lock"], beside: "pyproject.toml", unless: [] },
  poetry: { files: ["poetry.lock"], beside: "pyproject.toml", unless: [] },
  pip: { files: ["pyproject.toml", "requirements.txt"], beside: null, unless: ["uv", "poetry"] },
  composer: { files: ["composer.json"], beside: null, unless: [] },
  go: { files: ["go.mod", "go.work"], beside: null, unless: [] },
};

/** Each tool's gate row: a row missing for a tool fails to compile, an extra one does not. */
const ROWS: Readonly<Record<BuildToolName, DefaultRow>> = BUILD_TOOL_ROWS;

/** The manifests `init detect` knows: `package.json`, then each build tool's. */
const MANIFESTS = [
  "package.json",
  ...new Set(
    BUILD_TOOL_NAMES.flatMap((name) =>
      BUILD_TOOLS[name].beside === null ? BUILD_TOOLS[name].files : [],
    ),
  ),
];

/** The stacks with a rule; a manifest none of them matches is `node`. */
const STACKS = [
  { stack: "electron", dependencies: ["electron"] },
  { stack: "next", dependencies: ["next"] },
  { stack: "angular", dependencies: ["@angular/core"] },
  { stack: "nuxt", dependencies: ["nuxt"] },
  { stack: "vue", dependencies: ["vue"] },
  { stack: "solid", dependencies: ["solid-js"] },
  { stack: "vite-react", dependencies: ["vite", "react"] },
] as const;
export type RepoStack = (typeof STACKS)[number]["stack"] | "node";

/** The fallback's fact, naming every row: `no dependency electron, …, or vite with react`. */
const STACK_ROWS = STACKS.map((row) => row.dependencies.join(" with "));
const NO_STACK = `no dependency ${STACK_ROWS.slice(0, -1).join(", ")}, or ${STACK_ROWS.at(-1) ?? ""}`;

/** The harnesses by name, as `aletha hook stop --harness` names them, and the root entries of each. */
const HARNESSES = [
  { harness: "claude", entries: [".claude", "CLAUDE.md"] },
  { harness: "codex", entries: [".codex"] },
  { harness: "cursor", entries: [".cursor", ".cursorrules"] },
  { harness: "omp", entries: [".omp"] },
] as const;
export type RepoHarness = (typeof HARNESSES)[number]["harness"];

/** GitLab CI is named and nothing is written for it: the PRD supports GitLab from GA. */
export type RepoCi = "github-actions" | "gitlab-ci" | "none";

const WORKFLOW_FILE = /\.ya?ml$/;
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * `text` as one line a terminal shows as it is: each control character, format character (a bidi
 * override, a zero-width character) and line break as `\u{…}`. What `init detect` prints of a
 * repository's own text goes through this or is refused.
 */
export function onOneLine(text: string): string {
  return text.replace(UNPRINTABLE, (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`);
}

/** The `.yml` and `.yaml` names among `workflows`, by name. */
function workflowFiles(workflows: readonly string[]): string[] {
  return workflows
    .filter((name) => WORKFLOW_FILE.test(name))
    .sort((a, b) => (a < b ? -1 : Number(a > b)));
}

/** The CI systems in order; `fact` is the file that shows the system, or undefined. */
const CI_SYSTEMS: readonly {
  readonly ci: RepoCi;
  readonly fact: (facts: RepoFacts) => string | undefined;
}[] = [
  {
    ci: "github-actions",
    fact: ({ workflows }) => {
      const [file] = workflowFiles(workflows);
      return file === undefined ? undefined : `.github/workflows/${file}`;
    },
  },
  {
    ci: "gitlab-ci",
    fact: ({ entries }) => (entries.includes(".gitlab-ci.yml") ? ".gitlab-ci.yml" : undefined),
  },
];

/**
 * A detected build tool and its row in the first `.aletha/gate.json` (`buildToolRow`). `rival`:
 * its lockfile has a rival next to the same manifest, which leaves the row to write undecided.
 */
type DetectedBuildTool = Detected<BuildToolName> & {
  readonly check: InitialBuildCheck;
  readonly rival: boolean;
};

/** What `init` found at any root it knows. */
interface RootDetection {
  /** Sorted by name, each with its gate row; empty when the root shows no build tool. */
  readonly buildTools: readonly DetectedBuildTool[];
  /** Sorted by name; empty when the root shows no harness. */
  readonly harnesses: readonly Detected<RepoHarness>[];
  readonly ci: Detected<RepoCi>;
}

/** The JavaScript values of a root with `package.json`. */
interface JavaScriptDetection {
  /** The primary stack for choices that need one fixture or verifier. */
  readonly stack: Detected<RepoStack>;
  /** Every match in table order, or `node` alone when none matched. */
  readonly stacks: readonly Detected<RepoStack>[];
  readonly packageManager: DetectedPackageManager;
  readonly typescript: Detected<boolean>;
}

/** What `init` found at a root with `package.json`: the roots it sets up. */
export interface RepoDetection extends RootDetection, JavaScriptDetection {
  readonly packageJson: true;
  /** The line naming rival lockfiles next to one manifest, each with its tool; null: none. */
  readonly rivalLockfiles: string | null;
}

/** What `init` found at a root without `package.json`: at least one build tool. */
export interface RepoDetectionWithoutPackageJson extends RootDetection {
  readonly packageJson: false;
}

/** The detection, or one line per problem, each naming its fix. */
export type RepoDetectResult =
  | { readonly detection: RepoDetection | RepoDetectionWithoutPackageJson }
  | { readonly problems: readonly string[] };

type Judged<T> = { readonly value: T } | { readonly problems: readonly string[] };

const MANAGER_FIELD =
  "expected a name and version such as pnpm@11.25.0, in printable characters without spaces, or no such key";

const dependencyNames = z.record(z.string(), z.unknown(), {
  error: "expected an object of package names",
});

/** The keys of a `package.json` the rules read; every other key is left alone. */
const manifestSchema = z.looseObject({
  packageManager: z
    .string({ error: MANAGER_FIELD })
    .regex(/^[\x21-\x7e]+$/, MANAGER_FIELD)
    .optional(),
  dependencies: dependencyNames.optional(),
  devDependencies: dependencyNames.optional(),
});
type Manifest = z.infer<typeof manifestSchema>;

/** `a`, `a and b`, `a, b and c`. */
function listed(items: readonly string[]): string {
  const last = items.at(-1) ?? "";
  return items.length < 2 ? last : `${items.slice(0, -1).join(", ")} and ${last}`;
}

function isManagerName(name: string): name is PackageManagerName {
  return PACKAGE_MANAGER_NAMES.some((known) => known === name);
}

/** The manifest's keys the rules read, or the problems of a manifest that cannot be judged. */
function readManifest(json: unknown): Judged<Manifest> {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return {
      problems: [
        'package.json is no JSON object: write the manifest as an object, such as {"name": "app"}',
      ],
    };
  }
  const result = manifestSchema.safeParse(json);
  if (result.success) return { value: result.data };
  return {
    problems: result.error.issues.map(
      (issue) => `package.json: ${issue.path.map(String).join(".")}: ${issue.message}`,
    ),
  };
}

type ManagerVerdict = DetectedPackageManager | { readonly problem: string };

/** The manager a `packageManager` field names: the text before its `@`. */
function managerOfField(field: string): ManagerVerdict {
  const [name = "", rest = ""] = field.split("@", 2);
  const [version = ""] = rest.split("+", 1);
  if (isManagerName(name)) {
    return {
      value: name,
      fact: `packageManager ${field}`,
      version: version === "" ? null : version,
    };
  }
  return {
    problem: `package.json: packageManager ${JSON.stringify(field)} names a package manager init does not know: set it to one of ${PACKAGE_MANAGER_NAMES.join(", ")}, followed by @ and its version`,
  };
}

/** The manager the root's lockfiles name; `npm` without one; a problem when two managers have one. */
function managerOfLockfiles(entries: ReadonlySet<string>): ManagerVerdict {
  const found = PACKAGE_MANAGER_NAMES.flatMap((name) => {
    const lockfile = PACKAGE_MANAGERS[name].lockfiles.find((file) => entries.has(file));
    return lockfile === undefined ? [] : [{ name, lockfile }];
  });
  const [first] = found;
  if (first === undefined) {
    return { value: "npm", fact: "no packageManager field, no lockfile", version: null };
  }
  if (found.length === 1) return { value: first.name, fact: first.lockfile, version: null };
  const files = listed(found.map(({ name, lockfile }) => `${lockfile} (${name})`));
  return {
    problem: `${files} are lockfiles of ${String(found.length)} package managers: delete the stale ones, or name the manager in the packageManager field of package.json`,
  };
}

function stacksOf(
  dependencies: ReadonlySet<string>,
): Pick<JavaScriptDetection, "stack" | "stacks"> {
  const stacks: Detected<RepoStack>[] = [];
  for (const { stack, dependencies: names } of STACKS) {
    if (!names.every((name) => dependencies.has(name))) continue;
    const fact = names.length === 1 ? `dependency ${names[0]}` : `dependencies ${listed(names)}`;
    stacks.push({ value: stack, fact });
  }
  const stack: Detected<RepoStack> = stacks[0] ?? { value: "node", fact: NO_STACK };
  if (stacks.length === 0) stacks.push(stack);
  return { stack, stacks };
}

function typescriptOf(
  dependencies: ReadonlySet<string>,
  entries: ReadonlySet<string>,
): Detected<boolean> {
  if (dependencies.has("typescript")) return { value: true, fact: "dependency typescript" };
  if (entries.has("tsconfig.json")) return { value: true, fact: "tsconfig.json" };
  return { value: false, fact: null };
}

function harnessesOf(entries: ReadonlySet<string>): Detected<RepoHarness>[] {
  return HARNESSES.flatMap((row) => {
    const entry = row.entries.find((name) => entries.has(name));
    return entry === undefined ? [] : [{ value: row.harness, fact: entry }];
  });
}

function ciOf(facts: RepoFacts): Detected<RepoCi> {
  for (const { ci, fact } of CI_SYSTEMS) {
    const found = fact(facts);
    if (found !== undefined) return { value: ci, fact: found };
  }
  return { value: "none", fact: null };
}

/** A build tool found, the root entry that shows it, and its row chosen from the root's entries. */
type FoundBuildTool = DetectedBuildTool & { readonly fact: string };

/** The build tools the root's entries show, sorted by name. */
function buildToolsOf(entries: ReadonlySet<string>): FoundBuildTool[] {
  const found: FoundBuildTool[] = [];
  for (const name of BUILD_TOOL_NAMES) {
    const { files, beside, unless } = BUILD_TOOLS[name];
    const file = files.find((entry) => entries.has(entry));
    const besideFound = beside === null || entries.has(beside);
    if (file === undefined || !besideFound || found.some((tool) => unless.includes(tool.value))) {
      continue;
    }
    found.push({ value: name, fact: file, check: buildToolRow(ROWS[name], entries), rival: false });
  }
  const rivals = rivalsOf(found);
  return found
    .map((tool) => ({ ...tool, rival: rivals.includes(tool.value) }))
    .sort((a, b) => (a.value < b.value ? -1 : Number(a.value > b.value)));
}

/** The tools with a lockfile next to one manifest, in the order of the table; none for one. */
function rivalsOf(found: readonly Detected<BuildToolName>[]): BuildToolName[] {
  const beside = found.map(({ value }) => BUILD_TOOLS[value].beside).find((name) => name !== null);
  const rivals = BUILD_TOOL_NAMES.filter(
    (name) => BUILD_TOOLS[name].beside === beside && found.some(({ value }) => value === name),
  );
  return rivals.length < 2 ? [] : rivals;
}

/** The line on lockfiles of two tools next to one manifest; null when there are none. */
function rivalLockfiles(found: readonly FoundBuildTool[]): string | null {
  // In the order of the table, as the files are looked for, not by name.
  const rivals = rivalsOf(found).flatMap((name) => found.filter(({ value }) => value === name));
  const [first] = rivals;
  if (first === undefined) return null;
  const files = listed(rivals.map(({ value, fact }) => `${fact} (${value})`));
  return `${files} are lockfiles of ${String(rivals.length)} package managers next to ${BUILD_TOOLS[first.value].beside ?? ""}: delete the stale one`;
}

/** The stacks, package manager and TypeScript of a root's `package.json`, parsed as `json`. */
function javascriptOf(json: unknown, entries: ReadonlySet<string>): Judged<JavaScriptDetection> {
  const read = readManifest(json);
  if ("problems" in read) return read;
  const manifest = read.value;
  const packageManager =
    manifest.packageManager === undefined
      ? managerOfLockfiles(entries)
      : managerOfField(manifest.packageManager);
  if ("problem" in packageManager) return { problems: [packageManager.problem] };
  const dependencies = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ]);
  return {
    value: {
      ...stacksOf(dependencies),
      packageManager,
      typescript: typescriptOf(dependencies, entries),
    },
  };
}

/**
 * The problem of a root with neither `package.json` nor a build manifest; `aletha init detect` and
 * `aletha init` print it as it is, since `init` sets up a root with any of these manifests.
 */
export const NO_MANIFEST_PROBLEM = `no manifest init knows at the root: init reads ${listed(MANIFESTS)}; run it in the folder that holds one`;

/**
 * The problems of a root without `package.json`, decided by its build tools alone: none found, or
 * rival lockfiles. With `package.json` the JavaScript values stand and the build tools are listed.
 */
function buildToolProblems(buildTools: readonly FoundBuildTool[]): string[] {
  if (buildTools.length === 0) return [NO_MANIFEST_PROBLEM];
  const rivals = rivalLockfiles(buildTools);
  return rivals === null ? [] : [rivals];
}

/** One problem per workflow file whose name does not print as it is on one line. */
function workflowProblems(workflows: readonly string[]): string[] {
  return workflowFiles(workflows)
    .filter((name) => onOneLine(name) !== name)
    .map(
      (name) =>
        `.github/workflows: the file name "${onOneLine(name)}" holds a control or format character or a line break: rename the file`,
    );
}

/**
 * Detects stacks, package manager, TypeScript, build tools, harnesses and CI from `facts`. Only the
 * root counts: a monorepo root is read as its own manifest says, its workspace packages are not
 * looked at. A root without `package.json` has no JavaScript values and needs a build tool.
 */
export function detectRepo(facts: RepoFacts): RepoDetectResult {
  const entries = new Set(facts.entries);
  const javascript =
    facts.packageJson === null ? null : javascriptOf(facts.packageJson.json, entries);
  const buildTools = buildToolsOf(entries);
  // Without package.json the build tools alone decide what is refused.
  const decided = javascript ?? { problems: buildToolProblems(buildTools) };
  const problems = [
    ...("problems" in decided ? decided.problems : []),
    ...workflowProblems(facts.workflows),
  ];
  if (problems.length > 0) return { problems };
  const root = { buildTools, harnesses: harnessesOf(entries), ci: ciOf(facts) };
  if (javascript === null) return { detection: { packageJson: false, ...root } };
  // Every problem is in `problems`; this check only narrows the type.
  return "problems" in javascript
    ? { problems }
    : {
        detection: {
          packageJson: true,
          ...javascript.value,
          ...root,
          rivalLockfiles: rivalLockfiles(buildTools),
        },
      };
}

function line(label: string, value: string, fact: string | null): string {
  return fact === null ? `${label}: ${value}` : `${label}: ${value} (${fact})`;
}

/** `<label>: none`, or the values by name and in brackets their facts in the same order. */
function listLine(label: string, found: readonly Detected<string>[]): string {
  if (found.length === 0) return `${label}: none`;
  return line(
    label,
    found.map(({ value }) => value).join(", "),
    found.map(({ fact }) => fact).join(", "),
  );
}

const NO_PACKAGE_JSON = "no package.json";

/** The JavaScript lines: the values of `package.json`, or `none` without one. */
function javascriptLines(detection: RepoDetection | RepoDetectionWithoutPackageJson): string[] {
  if (!detection.packageJson) {
    return [
      line("stack", "none", NO_PACKAGE_JSON),
      line("package manager", "none", NO_PACKAGE_JSON),
      "typescript: no",
    ];
  }
  const { stacks, packageManager, typescript } = detection;
  return [
    listLine("stack", stacks),
    line("package manager", packageManager.value, packageManager.fact),
    line("typescript", typescript.value ? "yes" : "no", typescript.fact),
  ];
}

/** The six lines `aletha init detect` prints: each value, and in brackets the fact it rests on. */
export function detectionLines(
  detection: RepoDetection | RepoDetectionWithoutPackageJson,
): string[] {
  return [
    ...javascriptLines(detection),
    listLine("build tools", detection.buildTools),
    listLine("harness", detection.harnesses),
    line("ci", detection.ci.value, detection.ci.fact),
  ];
}
