import { Command } from "commander";
import { SKILLS_DIR, lintSkillsIn } from "./lint.ts";

export { localSkillsRoot } from "./state-root.ts";

/** `aletha skills lint [dir] [--root <dir>]`: every skill folder against the Agent Skills rules (V-1). */
export function skillsCommand(): Command {
  const skills = new Command("skills").description("check the repository's agent skills");
  skills
    .command("lint")
    .description(
      `check every skill folder: name, description, body length (default: ${SKILLS_DIR} of the state root: the local folder in local mode)`,
    )
    .argument("[dir]", "a skills directory inside the repository, for example .claude/skills")
    .option(
      "--root <dir>",
      "the repository whose skills are linted and whose paths are printed (default: the git work tree around the working directory)",
    )
    .action((dir: string | undefined, options: { root?: string }) => {
      const result = lintSkillsIn(process.cwd(), dir, options.root);
      for (const line of result.findings) console.error(line);
      if (result.code === 0) console.log(result.summary);
      else console.error(result.summary);
      process.exitCode = result.code;
    });
  return skills;
}
