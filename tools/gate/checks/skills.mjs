import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../lib/sh.mjs";

export const SKILLS_DIR = ".agents/skills";
const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_BODY_LINES = 500;

/**
 * Parses a `---` delimited frontmatter of top-level `key: value` lines. Indented lines (nested
 * values) are skipped. Returns `{ data, body, bodyStartLine }` or `{ error }`.
 */
export function parseFrontmatter(content) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") return { error: "must start with a `---` frontmatter line" };
  const end = lines.indexOf("---", 1);
  if (end === -1) return { error: "frontmatter is not closed by a `---` line" };
  const data = {};
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.startsWith("#") || /^\s/.test(line)) continue;
    const match = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (!match) return { error: `line ${i + 1}: expected \`key: value\`, got "${line}"` };
    let value = match[2].trim();
    if (value.length >= 2 && /^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    data[match[1]] = value;
  }
  return { data, body: lines.slice(end + 1).join("\n"), bodyStartLine: end + 2 };
}

function countLines(text) {
  if (text === "") return 0;
  return text.replace(/\n$/, "").split("\n").length;
}

/** Lints one skill; `dir` is the skill folder name, `content` its SKILL.md. */
export function lintSkill({ dir, content }) {
  const file = `${SKILLS_DIR}/${dir}/SKILL.md`;
  const parsed = parseFrontmatter(content);
  if (parsed.error) return [`${file}: ${parsed.error}`];
  const errors = [];
  const { name, description } = parsed.data;

  if (name === undefined || name === "") {
    errors.push(`${file}: frontmatter needs \`name\` (equal to the folder name "${dir}")`);
  } else {
    if (!NAME_PATTERN.test(name)) {
      errors.push(`${file}: \`name\` "${name}" must be lowercase kebab-case (a-z, 0-9, -)`);
    }
    if (name.length > 64) {
      errors.push(`${file}: \`name\` has ${name.length} characters, at most 64 allowed`);
    }
    if (name !== dir) {
      errors.push(`${file}: \`name\` "${name}" must equal the folder name "${dir}"`);
    }
  }

  if (description === undefined || description === "") {
    errors.push(`${file}: frontmatter needs a single-line \`description\` (1-1024 characters)`);
  } else {
    if (/^[>|][-+]?$/.test(description)) {
      errors.push(`${file}: \`description\` must be a single-line value, not a block scalar`);
    } else if (description.length > 1024) {
      errors.push(
        `${file}: \`description\` has ${description.length} characters, at most 1024 allowed`,
      );
    }
    if (!description.includes("Use when")) {
      errors.push(`${file}: \`description\` must say when to use the skill ("Use when …")`);
    }
  }

  const bodyLines = countLines(parsed.body);
  if (bodyLines > MAX_BODY_LINES) {
    errors.push(
      `${file}: body has ${bodyLines} lines, at most ${MAX_BODY_LINES} allowed; move detail into references/`,
    );
  }
  return errors;
}

export function check(root = ROOT) {
  const skillsDir = join(root, SKILLS_DIR);
  if (!existsSync(skillsDir)) return { status: "pass", output: `no ${SKILLS_DIR} directory` };
  const errors = [];
  const dirs = readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const dir of dirs) {
    const skillFile = join(skillsDir, dir, "SKILL.md");
    if (!existsSync(skillFile)) {
      errors.push(`${SKILLS_DIR}/${dir}: missing SKILL.md`);
      continue;
    }
    errors.push(...lintSkill({ dir, content: readFileSync(skillFile, "utf8") }));
  }
  return errors.length === 0
    ? { status: "pass", output: `${dirs.length} skills ok` }
    : { status: "fail", output: errors.join("\n") };
}
