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

describe("parseFrontmatter: the subset Stage 0 reads (#559)", () => {
  const parse = (lines) => parseFrontmatter(`---\n${lines.join("\n")}\n---\nbody\n`);

  it("ends a plain value at ` #`, and reads a quoted value before its comment", () => {
    expect(
      parse([
        "name: a#b # a comment",
        "description: 'It''s # text' # comment",
        'license: "x \\" y" # c',
        "empty: # only a comment",
      ]).data,
    ).toEqual({ name: "a#b", description: "It's # text", license: 'x " y', empty: "" });
  });

  it("refuses a duplicate key, naming the key and both lines", () => {
    expect(parse(["name: a", "description: x", "name: b"])).toEqual({
      error: "line 4: `name` is a duplicate key (first on line 2)",
    });
  });

  it("refuses an indented line below a one-line value", () => {
    expect(parse(["description: Does work.", "  Use when asked."]).error).toMatch(
      /^line 3: an indented line below a one-line value; Stage 0 reads /,
    );
  });

  it("refuses a value starting with an indicator, and a quote with text after it", () => {
    const values = ["[a, b]", "{a: b}", ",x", "&anchor x", "*alias", "!tag x", "- item", "> # c"];
    for (const value of values) {
      expect(parse([`name: ${value}`]).error, value).toMatch(
        new RegExp(`^line 2: \`name\`: a value starting with "\\${value[0]}"; Stage 0 reads `),
      );
    }
    expect(parse(['name: "a" b']).error).toBe(
      "line 2: `name`: a quoted value must end with its closing quote, or a ` # comment` after it",
    );
    expect(parse(["name: 'open"]).error).toMatch(/^line 2: `name`: a quoted value must end/);
    expect(parse(['name: "a\tb"']).error).toBe(
      "line 2: `name`: a double-quoted value may hold no control character and only the escapes JSON knows",
    );
  });

  it("refuses a key without a space after its colon", () => {
    expect(parse(["name:x"]).error).toBe('line 2: expected `key: value`, got "name:x"');
  });

  it("skips the indented lines of an empty value and of a block scalar", () => {
    expect(parse(["metadata:", "  a: b", "  # c", "description: >-", "  text"]).data).toEqual({
      metadata: "",
      description: ">-",
    });
  });
});
