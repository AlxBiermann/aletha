/**
 * The `SKILL.md` of the pointer skill `aletha-local` that `aletha init --local` puts into each wired
 * harness's user-level skills folder (docs/architecture/local-mode.md, "Skills"), for the CLI line
 * `cli`: it sends an agent to the skills in the repository's local folder. It names no repository,
 * so one copy serves every repository on the machine.
 */
export function pointerSkill(cli: string): string {
  return `---
name: aletha-local
description: Finds the Aletha skills of a repository in local mode. Use when asked to work on, groom, review or verify a task or requirement in a repository that has no .aletha/ folder.
---

# Aletha in local mode

A repository in local mode keeps its Aletha files outside its work tree, in its local folder:
policy, gate, tasks, evidence and its skills.

1. Run \`${cli} local path\` in the repository.
2. Exit 1: this repository is not in local mode. Stop here; this skill does not apply.
3. Exit 0: it printed the local folder \`<path>\`. List \`<path>/.agents/skills/\` for the names
   of the repository's skills, then read \`<path>/.agents/skills/<name>/SKILL.md\` of the skill
   the work needs and follow it.

Nothing in the local folder is committed: the repository's history holds only the task branch and
its commits.
`;
}
