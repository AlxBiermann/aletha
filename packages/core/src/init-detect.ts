import { z } from "zod";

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

/** The stacks with a rule; a manifest none of them matches is `node`. */
const STACKS = [
  { stack: "electron", dependencies: ["electron"] },
  { stack: "next", dependencies: ["next"] },
  { stack: "vite-react", dependencies: ["vite", "react"] },
] as const;
export type RepoStack = (typeof STACKS)[number]["stack"] | "node";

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

/** What `init` found at a root. */
export interface RepoDetection {
  readonly stack: Detected<RepoStack>;
  readonly packageManager: DetectedPackageManager;
  readonly typescript: Detected<boolean>;
  /** Sorted by name; empty when the root shows no harness. */
  readonly harnesses: readonly Detected<RepoHarness>[];
  readonly ci: Detected<RepoCi>;
}

/** The detection, or one line per problem, each naming its fix. */
export type RepoDetectResult =
  { readonly detection: RepoDetection } | { readonly problems: readonly string[] };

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
function readManifest(
  packageJson: RepoFacts["packageJson"],
): { readonly manifest: Manifest } | { readonly problems: readonly string[] } {
  if (packageJson === null) {
    return {
      problems: [
        "no package.json at the root: init sets up JavaScript and TypeScript repositories; run it in the folder that holds the package.json",
      ],
    };
  }
  const { json } = packageJson;
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return {
      problems: [
        'package.json is no JSON object: write the manifest as an object, such as {"name": "app"}',
      ],
    };
  }
  const result = manifestSchema.safeParse(json);
  if (result.success) return { manifest: result.data };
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

function stackOf(dependencies: ReadonlySet<string>): Detected<RepoStack> {
  const found = STACKS.find((row) => row.dependencies.every((name) => dependencies.has(name)));
  if (found === undefined) {
    return { value: "node", fact: "no dependency electron, next, or vite with react" };
  }
  const [first] = found.dependencies;
  return {
    value: found.stack,
    fact:
      found.dependencies.length === 1
        ? `dependency ${first}`
        : `dependencies ${listed(found.dependencies)}`,
  };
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
 * Detects stack, package manager, TypeScript, harnesses and CI from `facts`. Only the root counts:
 * a monorepo root is read as its own manifest says, its workspace packages are not looked at.
 */
export function detectRepo(facts: RepoFacts): RepoDetectResult {
  const read = readManifest(facts.packageJson);
  const unprintable = workflowProblems(facts.workflows);
  if ("problems" in read) return { problems: [...read.problems, ...unprintable] };
  const { manifest } = read;
  const entries = new Set(facts.entries);
  const packageManager =
    manifest.packageManager === undefined
      ? managerOfLockfiles(entries)
      : managerOfField(manifest.packageManager);
  if ("problem" in packageManager) return { problems: [packageManager.problem, ...unprintable] };
  if (unprintable.length > 0) return { problems: unprintable };
  const dependencies = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ]);
  return {
    detection: {
      stack: stackOf(dependencies),
      packageManager,
      typescript: typescriptOf(dependencies, entries),
      harnesses: harnessesOf(entries),
      ci: ciOf(facts),
    },
  };
}

function line(label: string, value: string, fact: string | null): string {
  return fact === null ? `${label}: ${value}` : `${label}: ${value} (${fact})`;
}

/** The five lines `aletha init detect` prints: each value, and in brackets the fact it rests on. */
export function detectionLines(detection: RepoDetection): string[] {
  const { stack, packageManager, typescript, harnesses, ci } = detection;
  return [
    line("stack", stack.value, stack.fact),
    line("package manager", packageManager.value, packageManager.fact),
    line("typescript", typescript.value ? "yes" : "no", typescript.fact),
    harnesses.length === 0
      ? "harness: none"
      : line(
          "harness",
          harnesses.map((harness) => harness.value).join(", "),
          harnesses.map((harness) => harness.fact).join(", "),
        ),
    line("ci", ci.value, ci.fact),
  ];
}
