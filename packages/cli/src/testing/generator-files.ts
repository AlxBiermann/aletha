/** Expected manifest order, independent of the file discovery used by init and update. */
export const GENERATOR_FILES = [
  "SKILL.md",
  "references/electron.md",
  "references/next.md",
  "references/no-driver.md",
  "references/vue.md",
  "references/web.md",
].map((file) => `.agents/skills/create-verification-skill/${file}`);
