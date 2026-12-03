import { describe, expect, it } from "vitest";
// Direct: `readFrontmatter` is the reader every Markdown contract shares, not exported by the index.
import { readFrontmatter } from "./feature-map.ts";
import { findFeatureMapDrift, lintFeatureMap, readFeatureMapCovers } from "./index.ts";

const FRONTMATTER = [
  "---",
  "covers:",
  '  - "packages/core/src/policy*"',
  "  - packages/cli/src/policy/**",
  "last_verified: 2026-11-17",
  "status: verified",
  "---",
];

const BODY = [
  "",
  "# policy check",
  "",
  "## Sub-features",
  "",
  "- Validates the policy; run `aletha policy check <path>` to pick a file.",
  "",
  "## How to get to it (user POV)",
  "",
  "Run `aletha policy check`.",
  "",
  "## Driving it with the CLI harness",
  "",
  "```sh",
  "node drive.mjs <feature>   # TODO inside a code block is not a placeholder",
  "## not a heading inside a code block",
  "```",
  "",
  "## Gotchas",
  "",
  "- None so far.",
];

function file(frontmatter: readonly string[], body: readonly string[]): string {
  return `${[...frontmatter, ...body].join("\n")}\n`;
}

function replaceLine(lines: readonly string[], from: string, to: string[]): string[] {
  const i = lines.indexOf(from);
  if (i === -1) throw new Error(`line not found: ${from}`);
  return [...lines.slice(0, i), ...to, ...lines.slice(i + 1)];
}

describe("lintFeatureMap", () => {
  it("accepts a complete feature map", () => {
    expect(lintFeatureMap(file(FRONTMATTER, BODY))).toEqual([]);
  });

  it("accepts flow lists, single quotes, and CRLF line endings", () => {
    const fm = [
      "---",
      "covers: ['packages/cli/src/map/**', \"packages/core/src/feature-map*\"]",
      "last_verified: 2026-11-17 # day of the drive",
      "status: draft",
      "---",
    ];
    expect(lintFeatureMap(file(fm, BODY).replaceAll("\n", "\r\n"))).toEqual([]);
  });

  it("names a missing section and the line of the section that follows it", () => {
    const body = replaceLine(BODY, "## How to get to it (user POV)", []).filter(
      (l) => l !== "Run `aletha policy check`.",
    );
    const findings = lintFeatureMap(file(FRONTMATTER, body));
    expect(findings).toEqual([
      {
        line: 17,
        section: "How to get to it (user POV)",
        message: 'missing section "## How to get to it (user POV)"',
      },
    ]);
  });

  it("names a missing last section at the end of the file", () => {
    const body = BODY.slice(0, BODY.indexOf("## Gotchas"));
    const findings = lintFeatureMap(file(FRONTMATTER, body));
    expect(findings).toEqual([
      { line: 25, section: "Gotchas", message: 'missing section "## Gotchas"' },
    ]);
  });

  it("requires the third section to start with `Driving it with`", () => {
    const body = replaceLine(BODY, "## Driving it with the CLI harness", ["## Driving"]);
    const messages = lintFeatureMap(file(FRONTMATTER, body)).map((f) => f.message);
    expect(messages).toContain('missing section "## Driving it with …"');
    expect(messages.some((m) => m.startsWith('unexpected section "## Driving"'))).toBe(true);
  });

  it("rejects sections out of order, duplicated, or unexpected", () => {
    const outOfOrder = [...BODY.slice(BODY.indexOf("## Gotchas")), "", ...BODY.slice(0, 18)];
    expect(lintFeatureMap(file(FRONTMATTER, outOfOrder)).map((f) => f.message)).toEqual([
      expect.stringMatching(/^section "## Gotchas" is out of order; expected "## Sub-features", /),
    ]);
    const extra = [...BODY, "", "## Notes", "", "More.", "", "## Gotchas", "", "Again."];
    const findings = lintFeatureMap(file(FRONTMATTER, extra));
    expect(findings.map((f) => [f.line, "section" in f ? f.section : f.key])).toEqual([
      [30, "Notes"],
      [34, "Gotchas"],
    ]);
    expect(findings[0]?.message).toMatch(/^unexpected section "## Notes"; a feature map has/);
    expect(findings[1]?.message).toBe('duplicate section "## Gotchas"');
  });

  it("reports an empty section at its heading", () => {
    const body = BODY.slice(0, -1);
    expect(lintFeatureMap(file(FRONTMATTER, body))).toEqual([
      { line: 26, section: "Gotchas", message: 'empty section "## Gotchas"' },
    ]);
  });

  it("reports each placeholder with its line and section, outside code only", () => {
    const body = replaceLine(BODY, "- None so far.", [
      "- TODO: describe the flake.",
      "- Output names the <feature name>; see <https://example.com> and `<code>`.",
      "- TBD",
    ]);
    expect(lintFeatureMap(file(FRONTMATTER, body))).toEqual([
      { line: 28, section: "Gotchas", message: 'placeholder "TODO"' },
      { line: 29, section: "Gotchas", message: 'placeholder "<feature name>"' },
      { line: 30, section: "Gotchas", message: 'placeholder "TBD"' },
    ]);
  });

  it("does not count words containing TODO as placeholders", () => {
    const body = replaceLine(BODY, "- None so far.", ["- TODOS and MASTODON are fine."]);
    expect(lintFeatureMap(file(FRONTMATTER, body))).toEqual([]);
  });

  it("names the key of an invalid status at its line", () => {
    const fm = replaceLine(FRONTMATTER, "status: verified", ["status: done"]);
    const findings = lintFeatureMap(file(fm, BODY));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ line: 6, key: "status" });
    expect(findings[0]?.message).toMatch(/^status: .*verified/);
  });

  it("names an invalid date and an empty covers list", () => {
    const fm = ["---", "covers: []", "last_verified: 17.11.2026", "status: stale", "---"];
    const findings = lintFeatureMap(file(fm, BODY));
    expect(findings.map((f) => ("key" in f ? [f.line, f.key] : null))).toEqual([
      [2, "covers"],
      [3, "last_verified"],
    ]);
  });

  it("points at the list item of an empty glob", () => {
    const fm = replaceLine(FRONTMATTER, "  - packages/cli/src/policy/**", ['  - ""']);
    const findings = lintFeatureMap(file(fm, BODY));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ line: 4, key: "covers" });
    expect(findings[0]?.message).toMatch(/^covers\.1: /);
  });

  it("names missing keys", () => {
    const fm = ["---", "status: draft", "---"];
    const keys = lintFeatureMap(file(fm, BODY)).map((f) => ("key" in f ? f.key : f.section));
    expect(keys).toEqual(["covers", "last_verified"]);
  });

  it("rejects a file without frontmatter", () => {
    expect(lintFeatureMap(file([], BODY))).toEqual([
      {
        line: 1,
        key: "frontmatter",
        message: "missing frontmatter: the file must start with a `---` line",
      },
    ]);
  });

  it("rejects unterminated frontmatter and unsupported lines", () => {
    expect(lintFeatureMap("---\nstatus: draft\n").map((f) => f.message)).toContain(
      "frontmatter is not closed by a `---` line",
    );
    const bad = replaceLine(FRONTMATTER, "status: verified", ["status: verified", "  oops"]);
    expect(lintFeatureMap(file(bad, BODY))).toEqual([
      { line: 7, key: "frontmatter", message: "unsupported frontmatter line: oops" },
    ]);
  });
});

const QUOTE_UNCLOSED = "a quoted value must end with its closing quote, or a ` # comment` after it";
const BAD_ESCAPE =
  "a double-quoted value may hold no control character and only the escapes JSON knows";
const FLOW_COMMENT = "a ` # comment` inside a flow list hides its closing `]`";

describe("readFrontmatter: quoted scalars", () => {
  it.each([
    ["a double-quoted value before a comment", 'name: "qname" # a comment', "qname"],
    ["a single-quoted value before a comment", "name: 'qname' # a comment", "qname"],
    ["a `#` inside double quotes", 'name: "a # b"', "a # b"],
    ["a `#` inside single quotes before a comment", "name: 'a # b' # c", "a # b"],
    ["an escaped double quote", 'name: "say \\"hi\\" # x" # c', 'say "hi" # x'],
    ["a doubled single quote", "name: 'it''s' # c", "it's"],
    ["a plain value before a comment", "name: plain # c", "plain"],
    ["a plain value with `#` and quotes inside", `name: a#b it's "x"`, `a#b it's "x"`],
  ])("reads %s", (_label, line, value) => {
    const read = readFrontmatter(`---\n${line}\n---\n`);
    expect(read.findings).toEqual([]);
    expect(read.fields).toEqual({ name: value });
  });

  it("reads quoted list items, flow list items and nested map values", () => {
    const read = readFrontmatter(
      [
        "---",
        "covers:",
        '  - "src/**" # all',
        "  - 'lib/*' # some",
        "flow: [\"a # b\", 'c']",
        "meta:",
        '  owner: "me" # c',
        "---",
      ].join("\n"),
    );
    expect(read.findings).toEqual([]);
    expect(read.fields).toEqual({
      covers: ["src/**", "lib/*"],
      flow: ["a # b", "c"],
      meta: { owner: "me" },
    });
  });

  it.each([
    ["text after a closing double quote", ['name: "a" b'], 2, "name", QUOTE_UNCLOSED],
    ["text after a closing single quote", ["name: 'a' b"], 2, "name", QUOTE_UNCLOSED],
    ["a comment without a space before it", ['name: "a"# c'], 2, "name", QUOTE_UNCLOSED],
    ["a missing closing double quote", ['name: "a'], 2, "name", QUOTE_UNCLOSED],
    ["a missing closing single quote", ["name: 'a"], 2, "name", QUOTE_UNCLOSED],
    ["an escape JSON does not know", ['name: "a \\q"'], 2, "name", BAD_ESCAPE],
    ["a raw tab inside double quotes", ['name: "a\tb"'], 2, "name", BAD_ESCAPE],
    ["a flow item with text after its quote", ['covers: ["a" b]'], 2, "covers", QUOTE_UNCLOSED],
    [
      "comments after flow items, once for their line",
      ['covers: ["a" # c, "b" # d]'],
      2,
      "covers",
      FLOW_COMMENT,
    ],
    ["a plain comment after a flow item", ["covers: [a # c, b]"], 2, "covers", FLOW_COMMENT],
    ["a flow item that is only a comment", ["covers: [a, # c]"], 2, "covers", FLOW_COMMENT],
    [
      "a list item with text after its quote",
      ["covers:", '  - "a" b'],
      3,
      "covers",
      QUOTE_UNCLOSED,
    ],
    [
      "a nested value with text after its quote",
      ["meta:", "  owner: 'me' x"],
      3,
      "meta",
      QUOTE_UNCLOSED,
    ],
  ])("refuses %s at its line", (_label, lines, line, key, message) => {
    const read = readFrontmatter(["---", ...lines, "---"].join("\n"));
    expect(read.findings).toEqual([{ line, key, message: `\`${key}\`: ${message}` }]);
  });
});

describe("readFrontmatter: a value that is only a comment", () => {
  it.each([
    ["a top-level key", ["name: # c"], { name: null }],
    ["a top-level key with a block below", ["covers: # c", "  - a"], { covers: ["a"] }],
    ["a nested map value", ["meta:", "  owner: # c"], { meta: { owner: "" } }],
    ["a list item", ["covers:", "  - # c", "  - a"], { covers: ["", "a"] }],
  ])("reads it as empty on %s, as YAML does", (_label, lines, fields) => {
    const read = readFrontmatter(["---", ...lines, "---"].join("\n"));
    expect(read.findings).toEqual([]);
    expect(read.fields).toEqual(fields);
  });
});

describe("readFrontmatter: a value starting with a YAML indicator (#594)", () => {
  const indicator = (c: string) =>
    `a value starting with "${c}"; quote it: this reader takes no YAML syntax that starts with "${c}"`;
  const read = (lines: string[], flowLists = true) =>
    readFrontmatter(["---", ...lines, "---"].join("\n"), { flowLists });

  it.each([
    ["an anchor", ["name: &a x"], 2, "name", "&"],
    ["an unclosed flow list", ["covers: [a, b"], 2, "covers", "["],
    ["a block indicator", ["name: - x"], 2, "name", "-"],
    ["text after a block-scalar indicator", ["name: > x"], 2, "name", ">"],
    ["a list item", ["covers:", "  - *.ts"], 3, "covers", "*"],
    ["a nested value", ["meta:", "  owner: !tag x"], 3, "meta", "!"],
    ["a flow list item", ["covers: [a, {b}]"], 2, "covers", "{"],
  ])("refuses %s at its line", (_label, lines, line, key, c) => {
    expect(read(lines).findings).toEqual([{ line, key, message: `\`${key}\`: ${indicator(c)}` }]);
  });

  it("reads plain values with an indicator inside, `-` before a word, and block scalars", () => {
    const parsed = read(["name: a-b: c [d]", "id: -1", "note: |-", "  text"]);
    expect(parsed.findings).toEqual([]);
    expect(parsed.fields).toEqual({ name: "a-b: c [d]", id: "-1", note: "text" });
  });

  it("reads a flow list unless flow lists are off, then refuses its `[`", () => {
    expect(read(["covers: [a, b]"]).fields).toEqual({ covers: ["a", "b"] });
    expect(read(["license: [a, b]"], false).findings).toEqual([
      { line: 2, key: "license", message: `\`license\`: ${indicator("[")}` },
    ]);
  });
});

describe("readFeatureMapCovers", () => {
  it("returns the covers globs, quoted or not, regardless of other keys", () => {
    const fm = replaceLine(FRONTMATTER, "status: verified", ["status: nope"]);
    expect(readFeatureMapCovers(file(fm, []))).toEqual({
      ok: true,
      covers: ["packages/core/src/policy*", "packages/cli/src/policy/**"],
    });
  });

  it("names the key when covers is missing or empty", () => {
    const missing = FRONTMATTER.filter((l) => !l.includes("covers") && !l.startsWith("  - "));
    const result = readFeatureMapCovers(file(missing, BODY));
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.findings.map((f) => f.message)).toEqual([
      expect.stringMatching(/^covers: /),
    ]);
    const empty = readFeatureMapCovers(file(["---", "covers: []", "---"], BODY));
    expect(empty.ok ? [] : empty.findings.map((f) => [f.line, "key" in f && f.key])).toEqual([
      [2, "covers"],
    ]);
  });

  it("rejects a file without frontmatter", () => {
    expect(readFeatureMapCovers(file([], BODY))).toEqual({
      ok: false,
      findings: [expect.objectContaining({ key: "frontmatter", line: 1 })],
    });
  });
});

describe("findFeatureMapDrift", () => {
  // Stand-in for path.matchesGlob: `dir/**` matches below `dir/`, anything else exactly.
  const matches = (path: string, glob: string) =>
    glob.endsWith("/**") ? path.startsWith(glob.slice(0, -2)) : path === glob;
  const maps = [
    { file: "features/a.md", covers: ["src/a/**"] },
    { file: "features/b.md", covers: ["src/b/**", "src/shared.ts"] },
  ];

  it("reports each map whose covered paths changed without the map, with those paths", () => {
    const changed = ["src/a/x.ts", "src/shared.ts", "src/b/y.ts", "README.md"];
    expect(findFeatureMapDrift(maps, changed, matches)).toEqual([
      { file: "features/a.md", paths: ["src/a/x.ts"] },
      { file: "features/b.md", paths: ["src/shared.ts", "src/b/y.ts"] },
    ]);
  });

  it("accepts a covered change when the map changed too", () => {
    expect(findFeatureMapDrift(maps, ["src/a/x.ts", "features/a.md"], matches)).toEqual([]);
  });

  it("ignores changes outside every covers glob", () => {
    expect(findFeatureMapDrift(maps, ["src/c.ts", "docs/x.md"], matches)).toEqual([]);
    expect(findFeatureMapDrift(maps, [], matches)).toEqual([]);
  });
});
