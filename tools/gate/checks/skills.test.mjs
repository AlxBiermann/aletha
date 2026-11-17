import { describe, expect, it } from "vitest";
import { lintSkill, parseFrontmatter } from "./skills.mjs";

function skill({ name = "work-ticket", description = "Does work. Use when asked.", body = "" }) {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# Title\n${body}`;
}

describe("lintSkill", () => {
  it("accepts a valid skill", () => {
    expect(lintSkill({ dir: "work-ticket", content: skill({}) })).toEqual([]);
  });

  it("rejects a name that differs from the folder", () => {
    const errors = lintSkill({ dir: "work-ticket", content: skill({ name: "other-skill" }) });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('must equal the folder name "work-ticket"');
  });

  it("rejects names that are not kebab-case or too long", () => {
    const upper = "Work_Ticket";
    expect(lintSkill({ dir: upper, content: skill({ name: upper }) })[0]).toContain("kebab-case");
    const long = "a".repeat(65);
    expect(lintSkill({ dir: long, content: skill({ name: long }) })[0]).toContain("at most 64");
  });

  it("requires a description that says when to use the skill", () => {
    const errors = lintSkill({ dir: "work-ticket", content: skill({ description: "Does work." }) });
    expect(errors[0]).toContain("Use when");
    const tooLong = skill({ description: `Use when ${"x".repeat(1020)}` });
    expect(lintSkill({ dir: "work-ticket", content: tooLong })[0]).toContain("at most 1024");
  });

  it("rejects missing frontmatter and bodies over 500 lines", () => {
    expect(lintSkill({ dir: "work-ticket", content: "# No frontmatter\n" })[0]).toContain("---");
    const body = "line\n".repeat(500);
    expect(lintSkill({ dir: "work-ticket", content: skill({ body }) })[0]).toContain("at most 500");
  });
});

describe("parseFrontmatter", () => {
  it("reads quoted values and skips nested lines", () => {
    const parsed = parseFrontmatter('---\nname: "x"\nmetadata:\n  a: b\n---\nbody\n');
    expect(parsed.data).toEqual({ name: "x", metadata: "" });
    expect(parsed.body).toBe("body\n");
  });
});
