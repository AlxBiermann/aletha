import { readdirSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { join } from "node:path";
import type { VerifyRecordsLint, VerifySkillLint } from "@aletha/core";
import type { Command } from "commander";
import { localSkillsRoot } from "../skills/index.ts";
import { loadVerifySkill } from "./lint.ts";
import { probePath } from "./record.ts";

/** Where a repo keeps its skills; `--skill` defaults to the only `verify-*` folder there. */
export const SKILLS_DIR = ".agents/skills";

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

/** Adds `--skill <dir>` and `--root <dir>` to an `aletha verify` subcommand. */
export function targetOptions(command: Command): Command {
  return command
    .option(
      "--skill <dir>",
      `the skill folder (default: the only ${SKILLS_DIR}/verify-*/ folder of the root, or of the local folder in local mode)`,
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
  const real = probePath<string>(dir, realpathSync);
  const stat = real === null ? null : probePath<Stats>(real, statSync);
  if (real === null || stat === null) {
    return { ok: false, refusal: `--root ${shown(dir)}: no such folder` };
  }
  if (!stat.isDirectory()) return { ok: false, refusal: `--root ${shown(dir)}: not a folder` };
  return { ok: true, value: real };
}

/** A failed lookup makes the whole list inconclusive; never pick a skill from a partial list. */
export function skillNames(dir: string): string[] {
  const entries = probePath<string[]>(dir, readdirSync);
  if (entries === null) return [];
  const names: string[] = [];
  for (const name of entries) {
    if (!name.startsWith("verify-")) continue;
    const stat = probePath<Stats>(join(dir, name), statSync);
    if (stat === null) return [];
    if (stat.isDirectory()) names.push(name);
  }
  return names.sort();
}

/**
 * The only `verify-*` folder (or symlink to one) in the skills folder of `root`, as the user sees
 * it: below `where`, the skills folder as messages name it.
 */
function defaultSkill(root: string, where: string): Resolved<string> {
  const names = skillNames(join(root, SKILLS_DIR));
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
 * The skill the user named with `--skill`, else the only verify skill of the root (`--root`), else
 * of the state root of the work tree around the working directory: the local folder in local
 * mode (by its absolute path), the working directory otherwise.
 */
function namedSkill(options: TargetOptions, root: string): Resolved<string> {
  if (options.skill !== undefined) return { ok: true, value: options.skill };
  if (options.root !== undefined) {
    return defaultSkill(root, `${shown(options.root)}/${SKILLS_DIR}`);
  }
  const local = localSkillsRoot(".");
  if (!local.ok) return { ok: false, refusal: local.refusal };
  if (local.folder === null) return defaultSkill(root, SKILLS_DIR);
  return defaultSkill(local.folder, join(local.folder, SKILLS_DIR));
}

/**
 * The skill folder an `aletha verify` subcommand works on as the user named it (`namedSkill`),
 * and the real path of the root, where the app runs; nothing read yet.
 */
export function locateSkill(
  options: TargetOptions,
): Resolved<{ readonly skillDir: string; readonly root: string }> {
  const root = realRoot(options.root);
  if (!root.ok) return root;
  const found = namedSkill(options, root.value);
  if (!found.ok) return found;
  return { ok: true, value: { skillDir: found.value, root: root.value } };
}

/**
 * The skill and app an `aletha verify` subcommand works on: the root, the skill (`locateSkill`),
 * read and linted with `loadVerifySkill`, the same function as `aletha verify lint`. A skill with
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
      refusal: `${lint.name} has ${count} lint finding(s); see aletha verify lint ${shown(skillDir)}`,
    };
  }
  return { ok: true, value: { skill: loaded.root, root, lint, records: loaded.records } };
}
