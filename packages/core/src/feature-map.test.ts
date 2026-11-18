import { describe, expect, it } from "vitest";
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
  "- Validates the policy; run `trellis policy check <path>` to pick a file.",
  "",
  "## How to get to it (user POV)",
  "",
  "Run `trellis policy check`.",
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
      (l) => l !== "Run `trellis policy check`.",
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
