import { lintVerifySkill } from "@trellis/core";
import type { VerifyRecordsLint, VerifySkillLint } from "@trellis/core";
import { Command } from "commander";
import { checkRecords } from "./record.ts";
import { readSkillDir } from "./skill-dir.ts";

/**
 * A verify skill folder read and linted, or the one-line reason it could not be read. `lint` holds
 * the contract's findings, `records` those of the run records (#370), which a run does not refuse.
 */
export type LoadedVerifySkill =
  | { ok: true; root: string; lint: VerifySkillLint; records: VerifyRecordsLint }
  | { ok: false; refusal: string };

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
    const lint = lintVerifySkill(read.input);
    return { ok: true, root: read.root, lint, records: checkRecords(read.root, read.input, lint) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, refusal: `cannot read ${shown(dir)}: ${reason}` };
  }
}

/** `verify lint`'s options. */
interface LintOptions {
  requireVerified?: boolean;
}

function lintSkill(dir: string, options: LintOptions): number {
  const loaded = loadVerifySkill(dir);
  if (!loaded.ok) {
    console.error(`verify lint: ${loaded.refusal}`);
    return 1;
  }
  const { name, features } = loaded.lint;
  const findings = [...loaded.lint.findings, ...loaded.records.findings];
  // One line per finding: `<dir>/<file>:<line> <message>`, or `<dir>/<file>: <message>`.
  for (const { file, line, message } of findings) {
    console.error(`${shown(dir)}/${file}${line === null ? ":" : `:${String(line)}`} ${message}`);
  }
  if (findings.length > 0) {
    console.error(`verify lint: ${String(findings.length)} finding(s) in ${name}`);
    return 1;
  }
  const verified = loaded.records.verified.length;
  if (options.requireVerified === true && verified === 0) {
    const ids = features.map(({ id }) => id).join(", ");
    console.error(
      `verify lint: ${name} is a draft: no feature has a recorded passing run; run trellis verify drive <feature> --record (features: ${ids})`,
    );
    return 1;
  }
  const counts = `${String(features.length)} feature(s), ${String(verified)} verified`;
  console.log(`verify lint ok: ${name} (${counts})`);
  return 0;
}

/** `trellis verify lint <skill-dir> [--require-verified]`. */
export function lintCommand(): Command {
  return new Command("lint")
    .description(
      "check a verify-<app> skill folder against its contract and its run records without running it",
    )
    .argument("<skill-dir>", "the skill folder, for example .agents/skills/verify-web")
    .option(
      "--require-verified",
      "also refuse a draft: a skill none of whose features has a recorded passing run",
    )
    .action((dir: string, options: LintOptions) => {
      process.exitCode = lintSkill(dir, options);
    });
}
