import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { SKILL_NAME_MAX, VERIFY_SKILL_NAME } from "@aletha/core";
import { Command } from "commander";
import { writeRoot } from "./write-root.ts";

/** Where a repo keeps its skills, as `aletha verify` reads it. */
const SKILLS_DIR = ".agents/skills";

/**
 * The skeleton's template, a folder of data next to this module's source. The bundle under
 * `tools/vendor/` does not carry it (shipping templates is the publishable build's job, #30).
 */
const TEMPLATE = join(import.meta.dirname, "template/verify-app");

/** What a template's text holds where the scaffolded file gets the app's name. */
const APP = "<app>";

/**
 * A template file that would be code in this repo is stored as `<name>.txt` (to the gate's
 * `dead-code` check an `app.mjs` no entry point reaches is an unused file) and written as `<name>`.
 */
const STORED_SUFFIX = ".txt";

/** `verify new`'s options. */
interface NewOptions {
  root?: string;
}

/** The files to write, POSIX path relative to the skill folder → text, or the one-line refusal. */
type Planned = { ok: true; files: Map<string, string> } | { ok: false; refusal: string };

/**
 * The files of the template folder `dir`, sorted: path as the scaffold writes it → text with the
 * app's name put in. Null when `dir` is no folder; an empty folder gives no file.
 */
function readTemplate(dir: string, app: string): Map<string, string> | null {
  if (statSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) return null;
  const stored = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
  return new Map(
    stored.map((path) => [
      path.endsWith(STORED_SUFFIX) ? path.slice(0, -STORED_SUFFIX.length) : path,
      readFileSync(join(dir, path), "utf8").replaceAll(APP, app),
    ]),
  );
}

/**
 * Checks the name, the root, the target and the template; nothing is written before all four
 * hold. `shown` names the skill folder in the refusal of an existing one.
 */
function plan(app: string, root: string, shown: string, templateDir: string): Planned {
  const name = `verify-${app}`;
  if (!VERIFY_SKILL_NAME.test(name) || name.length > SKILL_NAME_MAX) {
    const longest = String(SKILL_NAME_MAX - "verify-".length);
    return {
      ok: false,
      refusal: `"${app}" is no app name: kebab-case of lowercase letters and digits, at most ${longest} characters (the skill is verify-<app>)`,
    };
  }
  if (statSync(root, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return { ok: false, refusal: `--root ${root}: no such folder` };
  }
  // lstat: a broken symlink of that name is in the way too.
  if (lstatSync(join(root, SKILLS_DIR, name), { throwIfNoEntry: false }) !== undefined) {
    return {
      ok: false,
      refusal: `${shown} already exists; nothing written (remove the folder or pick another name)`,
    };
  }
  const files = readTemplate(templateDir, app);
  if (files === null || files.size === 0) {
    return {
      ok: false,
      refusal: `no template at ${templateDir}: this build of aletha does not carry it; run aletha from its sources`,
    };
  }
  return { ok: true, files };
}

/**
 * Writes `files` and the empty `drivers/` into the new folder `skill`. When a write fails, what
 * this call created is removed again, parents included, so a second try is not refused by the
 * rest of the first; the error is thrown on.
 */
function write(skill: string, files: ReadonlyMap<string, string>): void {
  const created = mkdirSync(skill, { recursive: true });
  try {
    for (const [path, text] of files) {
      mkdirSync(dirname(join(skill, path)), { recursive: true });
      writeFileSync(join(skill, path), text, { flag: "wx" });
    }
    // Git keeps no empty folder, so the template has none: the generator adds the drivers here.
    mkdirSync(join(skill, "drivers"), { recursive: true });
  } catch (error) {
    if (created !== undefined) rmSync(created, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Writes the skeleton `<root>/.agents/skills/verify-<app>/`; without `--root`, into the local
 * folder when that is the state root of the work tree around the working directory, shown by its
 * absolute path. Returns the exit code.
 */
function scaffold(app: string, options: NewOptions, templateDir: string): number {
  const skill = `${SKILLS_DIR}/verify-${app}`;
  let shown = skill;
  try {
    const where = writeRoot(options.root);
    if (!where.ok) {
      console.error(`verify new: ${where.refusal}`);
      return 1;
    }
    shown = where.shown(skill);
    const planned = plan(app, where.root, shown, templateDir);
    if (!planned.ok) {
      console.error(`verify new: ${planned.refusal}`);
      return 1;
    }
    write(join(where.root, skill), planned.files);
    console.log(`created: ${shown} (${String(planned.files.size)} files)`);
    return 0;
  } catch (error) {
    // An IO error: a file where a folder is needed, a folder that may not be written.
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`verify new: cannot write ${shown}: ${reason}`);
    return 1;
  }
}

/**
 * `aletha verify new <app> [--root <dir>]`: writes the skeleton of a `verify-<app>` skill, a draft
 * whose `verify lint` findings are what the generator skill still has to write. `templateDir` is
 * where the skeleton's files are read from.
 */
export function newCommand(templateDir: string = TEMPLATE): Command {
  return new Command("new")
    .description(
      "write the skeleton of a verify-<app> skill to <root>/.agents/skills/verify-<app>: a draft to fill in",
    )
    .argument("<app>", "the app's name in kebab-case, for example web; the skill is verify-<app>")
    .option(
      "--root <dir>",
      "the app's repository root (default: the working directory, or the local folder in local mode)",
    )
    .action((app: string, options: NewOptions) => {
      process.exitCode = scaffold(app, options, templateDir);
    });
}
