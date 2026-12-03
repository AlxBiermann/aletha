import { describe, expect, it } from "vitest";
import { formatSkillFinding, lintSkill } from "./index.ts";

const DESCRIPTION = "Does work. Use when asked.";

function skillText(frontmatter: string[], body: string[] = ["# Title"]): string {
  return ["---", ...frontmatter, "---", ...body, ""].join("\n");
}

function valid(body?: string[]): string {
  return skillText(["name: work-ticket", `description: ${DESCRIPTION}`], body);
}

/** The output lines `aletha skills lint` prints for one skill folder. */
function lines(text: string, folder = "work-ticket"): string[] {
  return lintSkill({ folder, text }).map((finding) =>
    formatSkillFinding(`${folder}/SKILL.md`, finding),
  );
}

const crlf = (text: string) => text.replaceAll("\n", "\r\n");
const bodyOf = (count: number) => Array.from({ length: count }, (_, i) => `Line ${String(i)}.`);

describe("lintSkill", () => {
  it("accepts a valid skill", () => {
    expect(lintSkill({ folder: "work-ticket", text: valid() })).toEqual([]);
  });

  it("refuses a name that differs from the folder in Stage 0's words", () => {
    expect(lines(valid(), "correct")).toEqual([
      'correct/SKILL.md: `name` "work-ticket" must equal the folder name "correct"',
    ]);
  });

  it("refuses a name that is not kebab-case or longer than 64 characters", () => {
    const upper = "Work_Ticket";
    expect(lines(skillText([`name: ${upper}`, `description: ${DESCRIPTION}`]), upper)).toEqual([
      'Work_Ticket/SKILL.md: `name` "Work_Ticket" must be lowercase kebab-case (a-z, 0-9, -)',
    ]);
    const long = "a".repeat(65);
    expect(lines(skillText([`name: ${long}`, `description: ${DESCRIPTION}`]), long)).toEqual([
      `${long}/SKILL.md: \`name\` has 65 characters, at most 64 allowed`,
    ]);
  });

  it("refuses a missing name, an empty one and a list", () => {
    const needs =
      'work-ticket/SKILL.md: frontmatter needs `name` (equal to the folder name "work-ticket")';
    for (const name of [[], ['name: ""'], ["name:", "  - work-ticket"]]) {
      expect(lines(skillText([...name, `description: ${DESCRIPTION}`]))).toEqual([needs]);
    }
  });

  it("refuses a description that is missing, too long, or does not say when to use the skill", () => {
    const named = (description: string[]) =>
      lines(skillText(["name: work-ticket", ...description]));
    expect(named([])).toEqual([
      "work-ticket/SKILL.md: frontmatter needs a single-line `description` (1-1024 characters)",
    ]);
    expect(named(["description: Does work."])).toEqual([
      'work-ticket/SKILL.md: `description` must say when to use the skill ("Use when …")',
    ]);
    expect(named([`description: Use when ${"x".repeat(1020)}`])).toEqual([
      "work-ticket/SKILL.md: `description` has 1029 characters, at most 1024 allowed",
    ]);
  });

  it("refuses a body over 500 lines, counted the same in a CRLF file", () => {
    expect(lines(valid(bodyOf(500)))).toEqual([]);
    expect(lines(crlf(valid(bodyOf(500))))).toEqual([]);
    const over = [
      "work-ticket/SKILL.md: body has 501 lines, at most 500 allowed; move detail into references/",
    ];
    expect(lines(valid(bodyOf(501)))).toEqual(over);
    expect(lines(crlf(valid(bodyOf(501))))).toEqual(over);
  });

  it("reports a frontmatter the parser rejects with its line, and the rules still apply", () => {
    const text = skillText(["name: work-ticket", "this is not yaml", "description: Does work."]);
    expect(lines(text)).toEqual([
      "work-ticket/SKILL.md: line 3: unsupported frontmatter line: this is not yaml",
      'work-ticket/SKILL.md: `description` must say when to use the skill ("Use when …")',
    ]);
    expect(lines(crlf(text))).toEqual(lines(text));
    const duplicate = skillText([
      "name: work-ticket",
      "name: work-ticket",
      `description: ${DESCRIPTION}`,
    ]);
    expect(lines(duplicate)).toEqual(["work-ticket/SKILL.md: line 3: name: duplicate key"]);
  });

  it("reports only the parser's finding without a frontmatter block, also over 500 lines", () => {
    expect(lines(["# Title", ...bodyOf(600), ""].join("\n"))).toEqual([
      "work-ticket/SKILL.md: line 1: missing frontmatter: the file must start with a `---` line",
    ]);
    const unclosed = ["---", "name: work-ticket", `description: ${DESCRIPTION}`, ...bodyOf(600)];
    for (const text of [unclosed.join("\n"), crlf(unclosed.join("\n"))]) {
      expect(lines(text)).toEqual([
        "work-ticket/SKILL.md: line 1: frontmatter is not closed by a `---` line",
      ]);
    }
  });

  it("reads a folded description and checks the folded text", () => {
    const folded = (second: string) =>
      skillText(["name: work-ticket", "description: >", "  Does work.", `  ${second}`]);
    expect(lines(folded("Use when asked."))).toEqual([]);
    expect(lines(folded("Apply when asked."))).toEqual([
      'work-ticket/SKILL.md: `description` must say when to use the skill ("Use when …")',
    ]);
  });

  it("reads a YAML comment as no part of the description", () => {
    const text = skillText(["name: work-ticket", "description: Does work. # Use when asked."]);
    expect(lines(text)).toEqual([
      'work-ticket/SKILL.md: `description` must say when to use the skill ("Use when …")',
    ]);
  });

  it("reads a description that is only a comment as none, as Stage 0 does", () => {
    const text = skillText(["name: work-ticket", "description: # Use when asked."]);
    expect(lines(text)).toEqual([
      "work-ticket/SKILL.md: frontmatter needs a single-line `description` (1-1024 characters)",
    ]);
  });

  it("ignores placeholders and any sections: a skill's body is free Markdown", () => {
    const text = skillText(
      ["name: work-ticket", "description: Use when given <N>."],
      ["## Anything", "TODO <later>", "## Empty"],
    );
    expect(lines(text)).toEqual([]);
  });

  it("refuses a flow list as Stage 0 does, at its line (#594)", () => {
    const text = skillText(["name: work-ticket", `description: ${DESCRIPTION}`, "license: [a, b]"]);
    expect(lines(text)).toEqual([
      'work-ticket/SKILL.md: line 4: `license`: a value starting with "["; quote it: this reader takes no YAML syntax that starts with "["',
    ]);
  });
});
