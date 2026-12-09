import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { verifierReferences } from "@aletha/core";
import type { Verifier } from "@aletha/core";
import { Command } from "commander";
import { VERIFIERS } from "./verifiers.ts";
import { writeRoot } from "./write-root.ts";

/** The generator skill: the name of its folder in the template and in a repository. */
const GENERATOR = "create-verification-skill";

/** Where the generator goes in a repository, relative to its root, as every message shows it. */
const TARGET = `.agents/skills/${GENERATOR}`;

/** The template, read next to this module's source; a bundle does not carry it (#30). */
const TEMPLATE = join(import.meta.dirname, "template", GENERATOR);

/**
 * The generator's files that were written, relative to the skill folder, or the refusal: one line
 * per problem.
 */
export type GeneratorInstall = { ok: true; files: string[] } | { ok: false; refusal: string };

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
 * The generator's files: the template's paths and the text of each verifier's reference by its
 * path, all paths sorted; or the problems `verifierReferences` reports, one per line.
 */
function generatorFiles(
  files: readonly string[],
  verifiers: readonly Verifier[],
):
  | { ok: true; paths: string[]; references: Map<string, string> }
  | { ok: false; problems: string[] } {
  const result = verifierReferences(verifiers, files);
  if (!result.ok) return result;
  const references = new Map(result.files.map(({ path, text }) => [path, text]));
  return { ok: true, paths: [...files, ...references.keys()].sort(), references };
}

/**
 * The files `installGenerator` writes: each path below the skill folder, `/`-separated and sorted,
 * with its bytes, the template's read from it and each verifier's reference as UTF-8. None when
 * this build does not carry the template; a verifier `verifierReferences` refuses throws.
 */
export function generatorTemplate(
  verifiers: readonly Verifier[] = VERIFIERS,
): { readonly path: string; readonly bytes: Buffer }[] {
  const files = templateFiles(TEMPLATE);
  if (files.length === 0) return [];
  const generator = generatorFiles(files, verifiers);
  if (!generator.ok) throw new Error(generator.problems.join("\n"));
  return generator.paths.map((path) => {
    const reference = generator.references.get(path);
    return {
      path,
      bytes: reference === undefined ? readFileSync(join(TEMPLATE, path)) : Buffer.from(reference),
    };
  });
}

/** Why `root` is no folder to install into (a link to a folder is one), or null when it is. */
function rootProblem(root: string): string | null {
  try {
    return statSync(root).isDirectory() ? null : "not a folder";
  } catch {
    return "no such folder";
  }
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

/**
 * Writes the generator skill `create-verification-skill` into `<root>/.agents/skills/`: the files
 * of `template` and each verifier's reference as `references/<id>.md`. All or nothing: a verifier
 * `verifierReferences` refuses, and an existing folder, file or link of that name, are refused
 * and nothing is written, and a write that fails removes what it wrote before it throws.
 */
export function installGenerator(
  root: string,
  template: string = TEMPLATE,
  verifiers: readonly Verifier[] = VERIFIERS,
): GeneratorInstall {
  return installInto(root, TARGET, template, verifiers);
}

/** `installGenerator`, its refusals naming the skill folder as `shown`. */
function installInto(
  root: string,
  shown: string,
  template: string = TEMPLATE,
  verifiers: readonly Verifier[] = VERIFIERS,
): GeneratorInstall {
  const files = templateFiles(template);
  if (!files.includes("SKILL.md")) {
    return {
      ok: false,
      refusal: `no template at ${template}: this build of aletha does not carry the generator skill; run aletha from its sources`,
    };
  }
  const generator = generatorFiles(files, verifiers);
  if (!generator.ok) {
    return {
      ok: false,
      refusal: generator.problems.map((problem) => `${problem}; nothing written`).join("\n"),
    };
  }
  const problem = rootProblem(root);
  if (problem !== null) return { ok: false, refusal: `--root ${root}: ${problem}` };
  const target = join(root, TARGET);
  mkdirSync(dirname(target), { recursive: true });
  try {
    mkdirSync(target);
  } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
    return {
      ok: false,
      refusal: `${shown} already exists; nothing written (remove it to install the generator again)`,
    };
  }
  try {
    writeFiles(target, template, generator);
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
  return { ok: true, files: generator.paths };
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
  let result: GeneratorInstall;
  try {
    const where = writeRoot(options.root);
    if (where.ok) {
      shown = where.shown(TARGET);
      result = installInto(where.root, shown);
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
