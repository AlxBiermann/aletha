import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { verifierReferences } from "@aletha/core";
import type { Verifier } from "@aletha/core";
import { Command } from "commander";
import { probePath } from "./record.ts";
import { VERIFIERS } from "./verifiers.ts";
import { writeRoot } from "./write-root.ts";

export const GENERATOR = "create-verification-skill";
/**
 * The skills a repository tracks: `aletha init` installs them, `aletha update` maintains them, and
 * the installed manifest records their files.
 */
export const TRACKED_SKILLS = ["correct", GENERATOR] as const;
export type TrackedSkill = (typeof TRACKED_SKILLS)[number];
export type TemplateSkill = TrackedSkill | "groom-task" | "work-task" | "review-task";

/** The same relative path in the work tree or in the local folder. */
export function skillPath(name: TemplateSkill): string {
  return `.agents/skills/${name}`;
}

const TARGET = skillPath(GENERATOR);
const TEMPLATES = join(import.meta.dirname, "template");

/** Paths relative to the skill folder, or one line per problem. */
type SkillInstall = { ok: true; files: string[] } | { ok: false; refusal: string };

/** True for the error `code` of a file system call. */
function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/**
 * The regular files of the template folder, relative to it, `/`-separated and sorted; none when
 * the folder is missing. Dotfiles (a `.DS_Store` the Finder left) and other kinds of entry are no
 * template.
 */
function templateFiles(template: string): string[] {
  try {
    return readdirSync(template, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(template, join(entry.parentPath, entry.name)))
      .filter((file) => !file.split(sep).some((part) => part.startsWith(".")))
      .map((file) => file.split(sep).join("/"))
      .sort();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
}

/**
 * The template paths plus, for the generator only, the bundled verifiers' references.
 */
function skillFiles(
  files: string[],
  verifiers: readonly Verifier[],
):
  | { ok: true; paths: string[]; references: Map<string, string> }
  | { ok: false; problems: string[] } {
  if (verifiers.length === 0) return { ok: true, paths: files, references: new Map() };
  const result = verifierReferences(verifiers, files);
  if (!result.ok) return result;
  const references = new Map(result.files.map(({ path, text }) => [path, text]));
  return { ok: true, paths: [...files, ...references.keys()].sort(), references };
}

/**
 * The files `installSkill` writes for the generator: paths below the skill folder, sorted,
 * with its bytes, the template's read from it and each verifier's reference as UTF-8. None when
 * this build does not carry the template; a verifier `verifierReferences` refuses throws.
 */
export function generatorTemplate(
  verifiers: readonly Verifier[] = VERIFIERS,
): { readonly path: string; readonly bytes: Buffer }[] {
  const template = join(TEMPLATES, GENERATOR);
  const files = templateFiles(template);
  if (files.length === 0) return [];
  const generator = skillFiles(files, verifiers);
  if (!generator.ok) throw new Error(generator.problems.join("\n"));
  return generator.paths.map((path) => {
    const reference = generator.references.get(path);
    return {
      path,
      bytes: reference === undefined ? readFileSync(join(template, path)) : Buffer.from(reference),
    };
  });
}

/** The files `installSkill` writes for the tracked skill `name`, as `generatorTemplate` gives them. */
export function skillTemplate(name: TrackedSkill): ReturnType<typeof generatorTemplate> {
  if (name === GENERATOR) return generatorTemplate();
  const template = join(TEMPLATES, name);
  return templateFiles(template).map((path) => ({
    path,
    bytes: readFileSync(join(template, path)),
  }));
}

/** Why `root` is no folder to install into (a link to a folder is one), or null when it is. */
function rootProblem(root: string): string | null {
  const stat = probePath<Stats>(root, statSync);
  if (stat === null) return "no such folder";
  return stat.isDirectory() ? null : "not a folder";
}

/** Writes each of `paths` below `target`: a reference's text, or the template file's bytes. */
function writeFiles(
  target: string,
  template: string,
  { paths, references }: { paths: readonly string[]; references: ReadonlyMap<string, string> },
): void {
  for (const path of paths) {
    mkdirSync(dirname(join(target, path)), { recursive: true });
    writeFileSync(join(target, path), references.get(path) ?? readFileSync(join(template, path)));
  }
}

interface SkillOptions {
  readonly template?: string;
  readonly verifiers?: readonly Verifier[];
  /** How the CLI shows the target folder in a refusal. */
  readonly shown?: string;
}

/** Resolve and validate the source before creating anything at the destination. */
function prepareSkill(
  name: TemplateSkill,
  { template = join(TEMPLATES, name), verifiers = VERIFIERS }: SkillOptions,
) {
  const files = templateFiles(template);
  if (!files.includes("SKILL.md")) {
    const label = name === GENERATOR ? "generator" : name;
    return {
      refusal: `no template at ${template}: this build of aletha does not carry the ${label} skill; run aletha from its sources`,
    };
  }
  const skill = skillFiles(files, name === GENERATOR ? verifiers : []);
  if (!skill.ok) {
    return { refusal: skill.problems.map((problem) => `${problem}; nothing written`).join("\n") };
  }
  return { template, skill };
}

/**
 * Install one complete template. Never reuse an existing entry, even a dangling link.
 * On a failed copy remove only the folder this call created.
 */
export function installSkill(
  root: string,
  name: TemplateSkill,
  options: SkillOptions = {},
): SkillInstall {
  const source = prepareSkill(name, options);
  if (source.refusal !== undefined) return { ok: false, refusal: source.refusal };
  const problem = rootProblem(root);
  if (problem !== null) return { ok: false, refusal: `--root ${root}: ${problem}` };
  const path = skillPath(name);
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  try {
    mkdirSync(target);
  } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
    const what = name === GENERATOR ? "generator" : `${name} skill`;
    return {
      ok: false,
      refusal: `${options.shown ?? path} already exists; nothing written (remove it to install the ${what} again)`,
    };
  }
  try {
    writeFiles(target, source.template, source.skill);
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
  return { ok: true, files: source.skill.paths };
}

/** `verify install`'s options. */
interface InstallOptions {
  root?: string;
}

/**
 * Installs into `--root`; without it into the local folder when that is the state root of the
 * work tree around the working directory, shown by its absolute path, else the working directory.
 */
function install(options: InstallOptions): number {
  let shown = TARGET;
  let result: SkillInstall;
  try {
    const where = writeRoot(options.root);
    if (where.ok) {
      shown = where.shown(TARGET);
      result = installSkill(where.root, GENERATOR, { shown });
    } else {
      result = where;
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    result = { ok: false, refusal: `cannot install ${shown}: ${reason}` };
  }
  if (!result.ok) {
    for (const line of result.refusal.split("\n")) console.error(`verify install: ${line}`);
    return 1;
  }
  console.log(`installed: ${shown} (${String(result.files.length)} files)`);
  return 0;
}

/** `aletha verify install [--root <dir>]`. */
export function installCommand(): Command {
  return new Command("install")
    .description(
      `put the generator skill ${GENERATOR}, which writes a repository's verify-<app> skill, into ${TARGET}`,
    )
    .option(
      "--root <dir>",
      "the repository root (default: the working directory, or the local folder in local mode)",
    )
    .action((options: InstallOptions) => {
      process.exitCode = install(options);
    });
}
