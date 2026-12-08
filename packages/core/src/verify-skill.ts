import { z } from "zod";
import {
  exactSection,
  lintFeatureMap,
  lintMarkdownContract,
  readFrontmatter,
} from "./feature-map.ts";
import type { MarkdownContract } from "./feature-map.ts";
import { SKILL_NAME, skillFrontmatterRules } from "./skill.ts";
import type { SkillRuleFinding } from "./skill.ts";

export * from "./verify-skill-record.ts";
export * from "./verify-skill-run.ts";

/** A verify skill's folder name and its `SKILL.md` `name`: `verify-` and a kebab-case app name. */
export const VERIFY_SKILL_NAME = /^verify-[a-z0-9]+(-[a-z0-9]+)*$/;

/** A feature id: the stem of its map `features/<id>.md` and of its driver `drivers/<id>.mjs`. */
export const VERIFY_FEATURE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The H2 sections of a verify skill's `SKILL.md`, exactly these, in this order, none empty. */
export const VERIFY_SKILL_SECTIONS = [
  "Launch",
  "Doctor",
  "Drive",
  "Evidence",
  "Cleanup",
  "Helpers",
] as const;

/** The files every verify skill holds, as paths relative to the skill folder. */
export const VERIFY_SKILL_FILES = {
  skill: "SKILL.md",
  app: "app.mjs",
  readme: "features/README.md",
} as const;

/**
 * One entry of a skill folder as the caller read it, without following symlinks: `path` is POSIX
 * and relative to the folder; a symlink carries its raw `target` and whether it resolves outside
 * the folder. Folders are listed with their contents; a symlinked folder is not entered.
 */
export type VerifySkillEntry =
  | { path: string; kind: "file" | "dir" | "other" }
  | { path: string; kind: "symlink"; target: string; outside: boolean };

/** What `lintVerifySkill` checks: the folder's name, its entries, and the texts it needs. */
export interface VerifySkillInput {
  /** The skill folder's own name, for example `verify-web`. */
  folder: string;
  entries: readonly VerifySkillEntry[];
  /** The text of every path `verifySkillTextFiles(entries)` names. */
  texts: Readonly<Record<string, string>>;
}

/** One problem: the file relative to the skill folder, its 1-based line if any, the message. */
export interface VerifySkillFinding {
  file: string;
  line: number | null;
  message: string;
}

/** A map's `status`: a recorded passing run makes `verified` (#370); new maps are `draft`. */
const featureStatusSchema = z.enum(["verified", "draft", "stale"]);

export type VerifyFeatureStatus = z.infer<typeof featureStatusSchema>;

/**
 * A feature of the skill: its id, its map, its driver (null when the driver is missing), and the
 * map's `status` (null when the frontmatter does not hold a valid one, which is a finding).
 */
export interface VerifySkillFeature {
  id: string;
  map: string;
  driver: string | null;
  status: VerifyFeatureStatus | null;
}

/** The lint's verdict: no finding means the skill keeps the contract. */
export interface VerifySkillLint {
  name: string;
  /** Every feature map, sorted by id. */
  features: VerifySkillFeature[];
  /** Report order: structure, required files, SKILL.md, maps, pairs, README, modules, names. */
  findings: VerifySkillFinding[];
}

/**
 * The sections and placeholders of a verify skill's `SKILL.md`; its `name` and `description` are
 * checked by the rules of `skill.ts`, so the schema here is open.
 */
const SKILL_MD: MarkdownContract<unknown> = {
  frontmatter: z.unknown(),
  sections: VERIFY_SKILL_SECTIONS.map(exactSection),
  kind: "a verify skill's SKILL.md",
};

/** The `status` of a map's frontmatter, or null when it holds no valid one. */
function mapStatus(text: string | undefined): VerifyFeatureStatus | null {
  if (text === undefined) return null;
  const parsed = featureStatusSchema.safeParse(readFrontmatter(text).fields?.status);
  return parsed.success ? parsed.data : null;
}

const REQUIRED_FILES: readonly { path: string; missing: string }[] = [
  {
    path: VERIFY_SKILL_FILES.skill,
    missing: "missing; it holds the frontmatter and the sections Launch to Helpers",
  },
  { path: VERIFY_SKILL_FILES.app, missing: "missing; it exports doctor(ctx) and launch(ctx)" },
  {
    path: VERIFY_SKILL_FILES.readme,
    missing: 'missing; it holds the feature-map format and "Adding a feature", no list',
  },
];

const README_LISTS =
  'lists the features; the folder is the list (keep the format and "Adding a feature")';

/**
 * Names a generated skill must not hold, at any depth and in any case: the names this repo's
 * policy and `INITIAL_PROTECTED_PATHS` (`init-policy.ts`, the policy `aletha init` writes) protect
 * wherever they are, and `package.json` (#14). Folders and folder-scoped patterns of that list
 * (`.mvn/`, `.cargo/`, `gradle/…`, `requirements/…`) and wrapper scripts stay allowed: a skill has
 * no reason to copy them. In a repo Aletha guards, a skill holding one of these names would send
 * each PR that touches it to a human.
 */
const FORBIDDEN_NAMES: readonly { name: RegExp; fix: string }[] = [
  { name: /^scripts$/i, fix: "helpers belong in app.mjs or a driver" },
  { name: /^(agents|claude)\.md$/i, fix: "instructions belong in SKILL.md" },
  {
    name: /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.pnpmfile\..*|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|\.yarnrc\.yml|bun\.lockb?)$/i,
    fix: "the skill runs with the repo's own dependencies",
  },
  {
    name: /^(pom\.xml|(build|settings)\.gradle(\.kts)?|gradle\.properties|(settings-)?gradle\.lockfile|cargo\.(toml|lock)|rust-toolchain(\.toml)?|pyproject\.toml|setup\.(py|cfg)|requirements.*\.(txt|in)|(uv|poetry|pdm)\.lock|(uv|poetry)\.toml|pipfile(\.lock)?|composer\.(json|lock)|go\.(mod|sum|work|work\.sum))$/i,
    fix: "the skill runs with the repo's own dependencies",
  },
  {
    name: /^\.(java-version|sdkmanrc|tool-versions|python-version|php-version|go-version)$/i,
    fix: "the skill runs with the repo's own dependencies",
  },
  {
    name: /^(tsconfig.*\.json|eslint\.config\..*)$/i,
    fix: "the skill is plain .mjs under the repo's own config",
  },
  {
    name: /^(\.?clippy\.toml|deny\.toml|\.?ruff\.toml|\.flake8|\.?pylintrc|\.?mypy\.ini|pyrightconfig\.json|\.importlinter|phpstan.*\.neon.*|psalm.*\.xml.*|.*phpcs\.xml.*|deptrac.*\.yaml|\.golangci\..*)$/i,
    fix: "the skill is plain .mjs under the repo's own config",
  },
  { name: /^(\.gitattributes|codeowners)$/i, fix: "repo settings do not belong in a skill" },
];

const MAP_PATH = /^features\/([^/]+)\.md$/;
const DRIVER_PATH = /^drivers\/([^/]+)$/;

/** The extensions Node 24 loads as modules, TypeScript included (type stripping). */
const MODULE_FILE = /\.(?:[cm]?js|[cm]?ts)$/i;

const MODULE_OUTSIDE =
  "a module that is neither app.mjs nor a driver: no run record binds it, so an edit would not make a recorded run stale; move it into app.mjs or a driver";

/** The feature id of a map path `features/<id>.md` (not `README.md`), or null. */
function mapId(path: string): string | null {
  const id = MAP_PATH.exec(path)?.[1];
  return id === undefined || path === VERIFY_SKILL_FILES.readme ? null : id;
}

/** The paths whose text `lintVerifySkill` reads: SKILL.md, the README and every map, if files. */
export function verifySkillTextFiles(entries: readonly VerifySkillEntry[]): string[] {
  return entries
    .filter((entry) => entry.kind === "file")
    .map((entry) => entry.path)
    .filter((path) => path === "SKILL.md" || MAP_PATH.test(path))
    .sort();
}

/**
 * Checks a verify skill folder against the contract of `docs/architecture/verify-skill.md`, without
 * running any of its code. Findings come grouped in report order, each group sorted by file and
 * line, so the same folder always gives the same output.
 */
export function lintVerifySkill(input: VerifySkillInput): VerifySkillLint {
  const entries = [...input.entries].sort((a, b) => compare(a.path, b.path));
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const maps = entries.flatMap((entry) => {
    const id = mapId(entry.path);
    return id === null ? [] : [{ id, entry }];
  });
  const drivers = new Set(driverEntries(entries).flatMap((entry) => driverId(entry.path) ?? []));
  const ids = maps.map((map) => map.id);
  const groups = [
    structureFindings(entries),
    requiredFindings(byPath, ids),
    skillMdFindings(input.texts[VERIFY_SKILL_FILES.skill], input.folder),
    maps.flatMap(({ id, entry }) => mapFindings(id, entry, input.texts[entry.path])),
    pairFindings(entries, ids, drivers),
    readmeFindings(input.texts[VERIFY_SKILL_FILES.readme], ids),
    moduleFindings(entries),
    forbiddenFindings(entries),
  ];
  const features = ids.map((id) => ({
    id,
    map: `features/${id}.md`,
    driver: drivers.has(id) ? `drivers/${id}.mjs` : null,
    status: mapStatus(input.texts[`features/${id}.md`]),
  }));
  return { name: input.folder, features, findings: groups.flatMap(sortFindings) };
}

function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sortFindings(findings: VerifySkillFinding[]): VerifySkillFinding[] {
  return findings.sort((a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));
}

function isOutside(entry: VerifySkillEntry): boolean {
  return entry.kind === "symlink" && entry.outside;
}

/** `must be a regular file` for an entry that must be one; none for a file or an outside symlink. */
function regularFile(entry: VerifySkillEntry): VerifySkillFinding[] {
  if (entry.kind === "file" || isOutside(entry)) return [];
  const kind = {
    dir: "a folder",
    other: "a special file",
    symlink: "a symlink, which is not followed",
  }[entry.kind];
  const message = `must be a regular file, not ${kind}; put the file itself here`;
  return [{ file: entry.path, line: null, message }];
}

function structureFindings(entries: readonly VerifySkillEntry[]): VerifySkillFinding[] {
  const findings: VerifySkillFinding[] = [];
  for (const entry of entries) {
    if (entry.kind === "symlink" && entry.outside) {
      findings.push({
        file: entry.path,
        line: null,
        message: `symlink to ${entry.target} points out of the skill folder and is not followed; put the file itself here`,
      });
    }
  }
  for (const folder of ["drivers", "features"]) {
    const entry = entries.find((e) => e.path === folder);
    if (entry !== undefined && entry.kind !== "dir" && !isOutside(entry)) {
      const message = "must be a folder, not a file or a symlink; replace it with a folder";
      findings.push({ file: folder, line: null, message });
    }
  }
  return findings;
}

function requiredFindings(
  byPath: ReadonlyMap<string, VerifySkillEntry>,
  ids: readonly string[],
): VerifySkillFinding[] {
  const findings = REQUIRED_FILES.flatMap(({ path, missing }) => {
    const entry = byPath.get(path);
    if (entry === undefined) return [{ file: path, line: null, message: missing }];
    return regularFile(entry);
  });
  if (ids.length === 0) {
    findings.push({
      file: "features/",
      line: null,
      message: "no feature map; add features/<id>.md and its driver drivers/<id>.mjs",
    });
  }
  return findings;
}

/** The verify skill's own `name` rule on a kebab-case name: `verify-` and the app name. */
function verifyNameRule(name: unknown): SkillRuleFinding[] {
  if (typeof name !== "string" || !SKILL_NAME.test(name) || VERIFY_SKILL_NAME.test(name)) return [];
  const message = `\`name\` "${name}" must match ${VERIFY_SKILL_NAME.source}: verify- and the app name`;
  return [{ key: "name", message }];
}

/**
 * The findings of `SKILL.md`: the `name` and `description` rules of `skill.ts` (the words
 * `skills lint` prints) at their key's line, the prefix rule first, then the parser's, the sections
 * and placeholders. The group's stable sort by line keeps that order within a line.
 */
function skillMdFindings(text: string | undefined, folder: string): VerifySkillFinding[] {
  if (text === undefined) return [];
  const file = VERIFY_SKILL_FILES.skill;
  const lint = lintMarkdownContract(text, SKILL_MD);
  const findings = lint.findings.map(({ line, message }) => ({ file, line, message }));
  if (lint.fields === null) return findings;
  const rules = [
    ...verifyNameRule(lint.fields.name),
    ...skillFrontmatterRules(lint.fields, folder),
  ].map(({ key, message }) => ({ file, line: lint.keyLines.get(key) ?? 1, message }));
  return [...rules, ...findings];
}

function mapFindings(
  id: string,
  entry: VerifySkillEntry,
  text: string | undefined,
): VerifySkillFinding[] {
  const findings: VerifySkillFinding[] = [];
  if (!VERIFY_FEATURE_ID.test(id)) {
    findings.push({
      file: entry.path,
      line: null,
      message: `feature id "${id}" must match ${VERIFY_FEATURE_ID.source}; rename the map and its driver`,
    });
  }
  findings.push(...regularFile(entry));
  for (const { line, message } of text === undefined ? [] : lintFeatureMap(text)) {
    findings.push({ file: entry.path, line, message });
  }
  return findings;
}

/** The entries directly in `drivers/`, dotfiles skipped. */
function driverEntries(entries: readonly VerifySkillEntry[]): VerifySkillEntry[] {
  return entries.filter((entry) => {
    const name = DRIVER_PATH.exec(entry.path)?.[1];
    return name !== undefined && !name.startsWith(".");
  });
}

/** The feature id of a driver path `drivers/<id>.mjs`, or null. */
function driverId(path: string): string | null {
  const stem = /^drivers\/(.+)\.mjs$/.exec(path)?.[1];
  return stem !== undefined && VERIFY_FEATURE_ID.test(stem) ? stem : null;
}

function pairFindings(
  entries: readonly VerifySkillEntry[],
  ids: readonly string[],
  drivers: ReadonlySet<string>,
): VerifySkillFinding[] {
  const findings = driverEntries(entries).flatMap((entry): VerifySkillFinding[] => {
    const id = driverId(entry.path);
    if (id === null) {
      const message = "not a driver; drivers/ holds one <id>.mjs per feature map and nothing else";
      return [{ file: entry.path, line: null, message }];
    }
    const unpaired = ids.includes(id)
      ? []
      : [
          {
            file: entry.path,
            line: null,
            message: `no feature map features/${id}.md; add the map (format in features/README.md) or remove the driver`,
          },
        ];
    return [...unpaired, ...regularFile(entry)];
  });
  for (const id of ids.filter((map) => !drivers.has(map))) {
    findings.push({
      file: `features/${id}.md`,
      line: null,
      message: `no driver drivers/${id}.mjs; add the driver or remove the map`,
    });
  }
  return findings;
}

function readmeFindings(text: string | undefined, ids: readonly string[]): VerifySkillFinding[] {
  if (text === undefined) return [];
  // A kebab-case id holds no regex syntax; other ids are refused as map names already.
  const names = ids
    .filter((id) => VERIFY_FEATURE_ID.test(id))
    .map((id) => new RegExp(`(?<![\\w.-])${id}\\.md(?![\\w-])`));
  return text.split(/\r?\n/).flatMap((line, index) => {
    const lists = /^\s*\|/.test(line) || names.some((name) => name.test(line));
    return lists
      ? [{ file: VERIFY_SKILL_FILES.readme, line: index + 1, message: README_LISTS }]
      : [];
  });
}

/**
 * A place where no run record binds a module (#370): not `app.mjs`, not a driver (a non-dot entry
 * of `drivers/`), and no protected name in the path, which `forbiddenFindings` reports instead.
 */
function unrecordedPlace(path: string): boolean {
  const driver = DRIVER_PATH.exec(path)?.[1];
  if (path === VERIFY_SKILL_FILES.app || (driver !== undefined && !driver.startsWith("."))) {
    return false;
  }
  const names = path.split("/");
  return !names.some((name) => FORBIDDEN_NAMES.some((forbidden) => forbidden.name.test(name)));
}

/** A module there could change what a recorded run executed without making it stale (#446). */
function moduleFindings(entries: readonly VerifySkillEntry[]): VerifySkillFinding[] {
  return entries
    .filter((entry) => (entry.kind === "file" || entry.kind === "symlink") && !isOutside(entry))
    .filter((entry) => MODULE_FILE.test(entry.path) && unrecordedPlace(entry.path))
    .map((entry) => ({ file: entry.path, line: null, message: MODULE_OUTSIDE }));
}

function forbiddenFindings(entries: readonly VerifySkillEntry[]): VerifySkillFinding[] {
  const findings: VerifySkillFinding[] = [];
  const reported: string[] = [];
  for (const entry of entries) {
    if (reported.some((path) => entry.path.startsWith(`${path}/`))) continue;
    const name = entry.path.slice(entry.path.lastIndexOf("/") + 1);
    const rule = FORBIDDEN_NAMES.find((forbidden) => forbidden.name.test(name));
    if (rule === undefined) continue;
    reported.push(entry.path);
    findings.push({
      file: entry.kind === "dir" ? `${entry.path}/` : entry.path,
      line: null,
      message: `not allowed in a generated skill (a protected name, so its PR would wait for a human); ${rule.fix}`,
    });
  }
  return findings;
}
