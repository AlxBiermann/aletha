import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { Command } from "commander";

/** The generator skill: the name of its folder in the template and in a repository. */
const GENERATOR = "create-verification-skill";

/** Where the generator goes in a repository, relative to its root, as every message shows it. */
const TARGET = `.agents/skills/${GENERATOR}`;

/** The template, read next to this module's source; a bundle does not carry it (#30). */
const TEMPLATE = join(import.meta.dirname, "template", GENERATOR);

/** The template's files that were written, relative to the skill folder, or the one-line refusal. */
export type GeneratorInstall = { ok: true; files: string[] } | { ok: false; refusal: string };

/** True for the error `code` of a file system call. */
function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/**
 * The regular files of the template folder, relative to it and sorted; none when the folder is
 * missing. Dotfiles (a `.DS_Store` the Finder left) and other kinds of entry are no template.
 */
function templateFiles(template: string): string[] {
  try {
    return readdirSync(template, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(template, join(entry.parentPath, entry.name)))
      .filter((file) => !file.split(sep).some((part) => part.startsWith(".")))
      .sort();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
}

/**
 * The files `installGenerator` copies, read from the template: each path below the skill folder,
 * `/`-separated, with its bytes. None when this build does not carry the template.
 */
export function generatorTemplate(): { readonly path: string; readonly bytes: Buffer }[] {
  return templateFiles(TEMPLATE).map((file) => ({
    path: file.split(sep).join("/"),
    bytes: readFileSync(join(TEMPLATE, file)),
  }));
}

/** Why `root` is no folder to install into (a link to a folder is one), or null when it is. */
function rootProblem(root: string): string | null {
  try {
    return statSync(root).isDirectory() ? null : "not a folder";
  } catch {
    return "no such folder";
  }
}

/**
 * Copies the generator skill `create-verification-skill` from `template` into
 * `<root>/.agents/skills/`. All or nothing: an existing folder, file or link of that name is
 * refused and left as it is, and a copy that fails removes what it wrote before it throws.
 */
export function installGenerator(root: string, template: string = TEMPLATE): GeneratorInstall {
  const files = templateFiles(template);
  if (!files.includes("SKILL.md")) {
    return {
      ok: false,
      refusal: `no template at ${template}: this build of aletha does not carry the generator skill; run aletha from its sources`,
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
      refusal: `${TARGET} already exists; nothing written (remove it to install the generator again)`,
    };
  }
  try {
    for (const file of files) {
      mkdirSync(dirname(join(target, file)), { recursive: true });
      copyFileSync(join(template, file), join(target, file));
    }
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
  return { ok: true, files };
}

/** `verify install`'s options. */
interface InstallOptions {
  root?: string;
}

function install(options: InstallOptions): number {
  let result: GeneratorInstall;
  try {
    result = installGenerator(options.root ?? ".");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    result = { ok: false, refusal: `cannot install ${TARGET}: ${reason}` };
  }
  if (!result.ok) {
    console.error(`verify install: ${result.refusal}`);
    return 1;
  }
  console.log(`installed: ${TARGET} (${String(result.files.length)} files)`);
  return 0;
}

/** `aletha verify install [--root <dir>]`. */
export function installCommand(): Command {
  return new Command("install")
    .description(
      `put the generator skill ${GENERATOR}, which writes a repository's verify-<app> skill, into ${TARGET}`,
    )
    .option("--root <dir>", "the repository root (default: the working directory)")
    .action((options: InstallOptions) => {
      process.exitCode = install(options);
    });
}
