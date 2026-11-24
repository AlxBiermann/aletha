import { lintVerifySkill } from "@trellis/core";
import type { VerifySkillFinding, VerifySkillLint } from "@trellis/core";
import { Command } from "commander";
import { readSkillDir } from "./skill-dir.ts";

/** A verify skill folder read and linted, or the one-line reason it could not be read. */
export type LoadedVerifySkill =
  { ok: true; root: string; lint: VerifySkillLint } | { ok: false; refusal: string };

/** `dir` as the user typed it, without trailing slashes: the prefix of every finding. */
function shown(dir: string): string {
  return dir.replace(/\/+$/, "") || "/";
}

/**
 * Reads the skill folder `dir` and checks it against the verify-skill contract without running any
 * of its code; the entry point for every `trellis verify` command that needs a valid skill.
 */
export function loadVerifySkill(dir: string): LoadedVerifySkill {
  try {
    const read = readSkillDir(dir);
    if (!read.ok) return { ok: false, refusal: `cannot read ${shown(dir)}: ${read.reason}` };
    return { ok: true, root: read.root, lint: lintVerifySkill(read.input) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, refusal: `cannot read ${shown(dir)}: ${reason}` };
  }
}

/** One finding as printed: `<dir>/<file>:<line> <message>`, or `<dir>/<file>: <message>`. */
export function findingLine(dir: string, finding: VerifySkillFinding): string {
  const at = finding.line === null ? ":" : `:${String(finding.line)}`;
  return `${shown(dir)}/${finding.file}${at} ${finding.message}`;
}

function lintSkill(dir: string): number {
  const loaded = loadVerifySkill(dir);
  if (!loaded.ok) {
    console.error(`verify lint: ${loaded.refusal}`);
    return 1;
  }
  const { name, features, findings } = loaded.lint;
  for (const finding of findings) console.error(findingLine(dir, finding));
  if (findings.length > 0) {
    console.error(`verify lint: ${String(findings.length)} finding(s) in ${name}`);
    return 1;
  }
  console.log(`verify lint ok: ${name} (${String(features.length)} feature(s))`);
  return 0;
}

/** `trellis verify lint <skill-dir>`. */
export function lintCommand(): Command {
  return new Command("lint")
    .description("check a verify-<app> skill folder against its contract without running it")
    .argument("<skill-dir>", "the skill folder, for example .agents/skills/verify-web")
    .action((dir: string) => {
      process.exitCode = lintSkill(dir);
    });
}
