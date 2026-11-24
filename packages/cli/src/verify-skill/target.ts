import { readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { VerifyRecordsLint, VerifySkillLint } from "@trellis/core";
import type { Command } from "commander";
import { loadVerifySkill } from "./lint.ts";

/** Where a repo keeps its skills; `--skill` defaults to the only `verify-*` folder there. */
const SKILLS_DIR = ".agents/skills";

/** `--skill` and `--root` as the user typed them. */
export interface TargetOptions {
  skill?: string | undefined;
  root?: string | undefined;
}

/**
 * A skill that keeps the contract and the app it verifies, both as real paths, and its run records'
 * lint: a map marked verified without a matching record does not stop a run.
 */
export interface VerifyTarget {
  readonly skill: string;
  readonly root: string;
  readonly lint: VerifySkillLint;
  readonly records: VerifyRecordsLint;
}

type Resolved<T> = { ok: true; value: T } | { ok: false; refusal: string };

/** Adds `--skill <dir>` and `--root <dir>` to a `trellis verify` subcommand. */
export function targetOptions(command: Command): Command {
  return command
    .option(
      "--skill <dir>",
      `the skill folder (default: the only ${SKILLS_DIR}/verify-*/ folder of the root)`,
    )
    .option("--root <dir>", "the app's repository root (default: the working directory)");
}

/** `dir` as the user typed it, without trailing slashes. */
function shown(dir: string): string {
  return dir.replace(/\/+$/, "") || "/";
}

/** The real path of the root folder, or why it is none. */
function realRoot(root: string | undefined): Resolved<string> {
  const dir = root ?? ".";
  try {
    const real = realpathSync(dir);
    if (statSync(real).isDirectory()) return { ok: true, value: real };
    return { ok: false, refusal: `--root ${shown(dir)}: not a folder` };
  } catch {
    return { ok: false, refusal: `--root ${shown(dir)}: no such folder` };
  }
}

/** The only `verify-*` folder (or symlink to one) in the root's skills folder, as the user sees it. */
function defaultSkill(root: string, typedRoot: string | undefined): Resolved<string> {
  const where = typedRoot === undefined ? SKILLS_DIR : `${shown(typedRoot)}/${SKILLS_DIR}`;
  let names: string[] = [];
  try {
    names = readdirSync(join(root, SKILLS_DIR))
      .filter(
        (name) =>
          name.startsWith("verify-") && statSync(join(root, SKILLS_DIR, name)).isDirectory(),
      )
      .sort();
  } catch {
    names = [];
  }
  const [name] = names;
  if (name === undefined) {
    return { ok: false, refusal: `no verify skill in ${where}; pass --skill <dir>` };
  }
  if (names.length > 1) {
    return {
      ok: false,
      refusal: `several verify skills in ${where} (${names.join(", ")}); pass --skill <dir>`,
    };
  }
  return { ok: true, value: `${where}/${name}` };
}

/**
 * The skill folder a `trellis verify` subcommand works on as the user named it (`--skill`, or the
 * root's only verify skill), and the real path of the root; nothing read yet.
 */
export function locateSkill(
  options: TargetOptions,
): Resolved<{ readonly skillDir: string; readonly root: string }> {
  const root = realRoot(options.root);
  if (!root.ok) return root;
  const found: Resolved<string> =
    options.skill === undefined
      ? defaultSkill(root.value, options.root)
      : { ok: true, value: options.skill };
  if (!found.ok) return found;
  return { ok: true, value: { skillDir: found.value, root: root.value } };
}

/**
 * The skill and app a `trellis verify` subcommand works on: the root, the skill (`locateSkill`),
 * read and linted with `loadVerifySkill`, the same function as `trellis verify lint`. A skill with
 * findings is refused, naming that command.
 */
export function resolveTarget(options: TargetOptions): Resolved<VerifyTarget> {
  const located = locateSkill(options);
  if (!located.ok) return located;
  const { skillDir, root } = located.value;
  const loaded = loadVerifySkill(skillDir);
  if (!loaded.ok) return { ok: false, refusal: loaded.refusal };
  const { lint } = loaded;
  if (lint.findings.length > 0) {
    const count = String(lint.findings.length);
    return {
      ok: false,
      refusal: `${lint.name} has ${count} lint finding(s); see trellis verify lint ${shown(skillDir)}`,
    };
  }
  return { ok: true, value: { skill: loaded.root, root, lint, records: loaded.records } };
}
