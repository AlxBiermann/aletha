import { Command } from "commander";
import { SKILLS_DIR, lintSkills, repositoryRoot } from "./lint.ts";

/** `trellis skills lint [dir]`: every skill folder against the Agent Skills rules (V-1). */
export function skillsCommand(): Command {
  const skills = new Command("skills").description("check the repository's agent skills");
  skills
    .command("lint")
    .description(
      `check every skill folder: name, description, body length (default: ${SKILLS_DIR})`,
    )
    .argument("[dir]", "a skills directory inside the repository, for example .claude/skills")
    .action((dir: string | undefined) => {
      const cwd = process.cwd();
      const result = lintSkills(repositoryRoot(cwd), dir, cwd);
      for (const line of result.findings) console.error(line);
      if (result.code === 0) console.log(result.summary);
      else console.error(result.summary);
      process.exitCode = result.code;
    });
  return skills;
}
