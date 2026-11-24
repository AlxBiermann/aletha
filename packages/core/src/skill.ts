import { z } from "zod";
import { lintMarkdownContract } from "./feature-map.ts";
import type { FeatureMapFinding, MarkdownContract } from "./feature-map.ts";

/**
 * The Agent Skills rules a skill folder keeps, in the words of Stage 0's `gate:skills`
 * (`tools/gate/checks/skills.mjs`), defined once for `trellis skills lint`. Stage 0 and this module
 * are pinned to each other by the shared cases under `fixtures/skills/cases/`.
 */

/** The file every skill folder holds. */
export const SKILL_FILE = "SKILL.md";

/** A skill's `name`: lowercase kebab-case, equal to its folder name (Agent Skills spec). */
export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The longest `name` the Agent Skills spec allows. */
export const SKILL_NAME_MAX = 64;

/** The longest `description` the Agent Skills spec allows. */
export const SKILL_DESCRIPTION_MAX = 1024;

/** What a `description` must say: when to use the skill (a Trellis rule beyond the spec, #248). */
export const SKILL_USE_WHEN = "Use when";

/** The most body lines a `SKILL.md` may have; detail belongs in `references/`. */
export const SKILL_BODY_MAX_LINES = 500;

/** The finding for a skill folder without its `SKILL.md`. */
export const MISSING_SKILL_FILE = `missing ${SKILL_FILE}`;

/**
 * One problem in a `SKILL.md`. `line` (1-based) is set for a frontmatter the parser rejects and
 * null for a rule, which Stage 0 reports without a line.
 */
export interface SkillFinding {
  line: number | null;
  message: string;
}

/** A skill as the caller read it: its folder name and the text of its `SKILL.md`. */
export interface SkillInput {
  folder: string;
  text: string;
}

/**
 * Only the frontmatter of a `SKILL.md`, read by the parser `map lint` and `verify lint` use: an
 * open schema and no sections, so its findings are the parser's (and placeholders, dropped here).
 */
const FRONTMATTER_ONLY: MarkdownContract<unknown> = {
  frontmatter: z.unknown(),
  sections: [],
  kind: "a skill's SKILL.md",
};

const PLACEHOLDER_FINDING = 'placeholder "';

/** The parser's findings: those keyed by the frontmatter or a key of it, without placeholders. */
function parserFindings(findings: readonly FeatureMapFinding[]): SkillFinding[] {
  return findings.flatMap((finding): SkillFinding[] =>
    "key" in finding && !finding.message.startsWith(PLACEHOLDER_FINDING)
      ? [{ line: finding.line, message: finding.message }]
      : [],
  );
}

/**
 * The body's line count. Only called when the parser read the frontmatter, so line 1 is `---`
 * and its block closes at the first later `---` line; lines split as the parser splits them.
 */
function bodyLineCount(text: string): number {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const close = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  return lines.length - close - 1;
}

function nameMessages(name: unknown, folder: string): string[] {
  if (typeof name !== "string" || name === "") {
    return [`frontmatter needs \`name\` (equal to the folder name "${folder}")`];
  }
  const messages: string[] = [];
  if (!SKILL_NAME.test(name)) {
    messages.push(`\`name\` "${name}" must be lowercase kebab-case (a-z, 0-9, -)`);
  }
  if (name.length > SKILL_NAME_MAX) {
    messages.push(
      `\`name\` has ${String(name.length)} characters, at most ${String(SKILL_NAME_MAX)} allowed`,
    );
  }
  if (name !== folder) messages.push(`\`name\` "${name}" must equal the folder name "${folder}"`);
  return messages;
}

function descriptionMessages(description: unknown): string[] {
  if (typeof description !== "string" || description === "") {
    return [
      `frontmatter needs a single-line \`description\` (1-${String(SKILL_DESCRIPTION_MAX)} characters)`,
    ];
  }
  const messages: string[] = [];
  if (description.length > SKILL_DESCRIPTION_MAX) {
    messages.push(
      `\`description\` has ${String(description.length)} characters, at most ${String(SKILL_DESCRIPTION_MAX)} allowed`,
    );
  }
  if (!description.includes(SKILL_USE_WHEN)) {
    messages.push(`\`description\` must say when to use the skill ("${SKILL_USE_WHEN} …")`);
  }
  return messages;
}

/**
 * Lints one skill's `SKILL.md`. Findings come in Stage 0's order: the frontmatter the parser
 * rejects (by line), then `name`, `description`, and the body's length. Without a readable
 * frontmatter block (missing or not closed) only that finding is reported.
 */
export function lintSkill({ folder, text }: SkillInput): SkillFinding[] {
  const lint = lintMarkdownContract(text, FRONTMATTER_ONLY);
  const findings = parserFindings(lint.findings);
  if (lint.fields === null) return findings;
  const rules = [
    ...nameMessages(lint.fields.name, folder),
    ...descriptionMessages(lint.fields.description),
  ];
  const bodyLines = bodyLineCount(text);
  if (bodyLines > SKILL_BODY_MAX_LINES) {
    rules.push(
      `body has ${String(bodyLines)} lines, at most ${String(SKILL_BODY_MAX_LINES)} allowed; move detail into references/`,
    );
  }
  return [...findings, ...rules.map((message) => ({ line: null, message }))];
}

/** A finding as one output line: `<file>: <message>`, with `line <n>: ` before a parser message. */
export function formatSkillFinding(file: string, { line, message }: SkillFinding): string {
  return line === null ? `${file}: ${message}` : `${file}: line ${String(line)}: ${message}`;
}
