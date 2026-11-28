import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../lib/sh.mjs";

const SKILLS_DIR = ".agents/skills";
const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_BODY_LINES = 500;

// The frontmatter subset Stage 0 reads by hand (no YAML parser): top-level `key: value` lines (a
// space or the line's end after the colon), blank and `#` comment lines, and as a value a plain
// scalar (` #` starts a comment), a whole single- or double-quoted scalar (a ` # comment` may
// follow), or nothing or a `>`/`|` block scalar indicator, whose indented lines below are skipped
// (nested maps such as `metadata:`, the block's text). Anything else is refused with its line.
const SUBSET =
  "Stage 0 reads top-level `key: value` lines with a plain or quoted one-line value, or an empty value or block scalar with indented lines below";
const KEY_LINE = /^([A-Za-z0-9_-]+):(?:\s(.*))?$/;
const BLOCK_SCALAR = /^[>|][-+]?$/;
// Flow collections, anchors, aliases, tags, directives, reserved characters, block indicators.
const INDICATOR = /^(?:[[\]{},&*!%@`|>]|[-?:](?:\s|$))/;
const SINGLE_QUOTED = /^'((?:[^']|'')*)'(?:\s+#.*)?$/;
const DOUBLE_QUOTED = /^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/;

/** A whole quoted value: `{ value }`, or `{ error }`. */
function readQuoted(text) {
  const single = SINGLE_QUOTED.exec(text);
  if (single) return { value: single[1].replaceAll("''", "'"), nested: false };
  const double = DOUBLE_QUOTED.exec(text);
  if (!double) {
    return { error: "a quoted value must end with its closing quote, or a ` # comment` after it" };
  }
  try {
    return { value: JSON.parse(`"${double[1]}"`), nested: false };
  } catch {
    return {
      error: "a double-quoted value may hold no control character and only the escapes JSON knows",
    };
  }
}

/**
 * The value written after a key's colon: `{ value, nested }` (`nested`: indented lines below
 * belong to it and are skipped), or `{ error }` for a value outside the subset.
 */
function readValue(raw) {
  const text = raw.trim();
  if (text === "" || text.startsWith("#")) return { value: "", nested: true };
  if (BLOCK_SCALAR.test(text)) return { value: text, nested: true };
  if (/^["']/.test(text)) return readQuoted(text);
  if (INDICATOR.test(text)) return { error: `a value starting with "${text[0]}"; ${SUBSET}` };
  return { value: text.replace(/\s+#.*$/, ""), nested: false };
}

/** Reads line `number` of the frontmatter into `state`; returns the error, if any. */
function readLine(state, line, number) {
  if (/^\s*(#|$)/.test(line)) return undefined;
  if (/^\s/.test(line)) {
    if (state.nested) return undefined;
    return `line ${number}: an indented line below a one-line value; ${SUBSET}`;
  }
  const match = KEY_LINE.exec(line);
  if (!match) return `line ${number}: expected \`key: value\`, got "${line}"`;
  const [, key, raw = ""] = match;
  const first = state.keyLines.get(key);
  if (first !== undefined)
    return `line ${number}: \`${key}\` is a duplicate key (first on line ${first})`;
  const read = readValue(raw);
  if (read.error) return `line ${number}: \`${key}\`: ${read.error}`;
  state.data[key] = read.value;
  state.keyLines.set(key, number);
  state.nested = read.nested;
  return undefined;
}

/**
 * Parses a `---` delimited frontmatter in the subset above. Returns `{ data, body, bodyStartLine }`
 * or `{ error }` for the first line outside the subset.
 */
export function parseFrontmatter(content) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") return { error: "must start with a `---` frontmatter line" };
  const end = lines.indexOf("---", 1);
  if (end === -1) return { error: "frontmatter is not closed by a `---` line" };
  const state = { data: {}, keyLines: new Map(), nested: false };
  for (let i = 1; i < end; i++) {
    const error = readLine(state, lines[i], i + 1);
    if (error !== undefined) return { error };
  }
  return { data: state.data, body: lines.slice(end + 1).join("\n"), bodyStartLine: end + 2 };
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
