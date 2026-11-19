import { describe, expect, it } from "vitest";
import { OUTSIDE_AGENT_PATHS, humanMergeFiles, protectedFiles } from "./index.ts";

// Agreement with Stage 0 on more cases is pinned by `fixtures/protected-paths/cases.json`
// (`packages/cli/src/gate/protected-paths-cases.test.ts`; core stays pure, so it reads no files).

/** The first pattern of `patterns` that `file` matches, or null. */
function firstMatch(file: string, patterns: readonly string[]): string | null {
  return protectedFiles([file], patterns)[0]?.pattern ?? null;
}

describe("protectedFiles", () => {
  it("lets ** span zero or more directories, including dot-directories", () => {
    expect(firstMatch("x.json", ["**/x.json"])).toBe("**/x.json");
    expect(firstMatch("a/.hidden/b/x.json", ["**/x.json"])).toBe("**/x.json");
    expect(firstMatch(".omp/hooks/pre/trellis.ts", [".omp/**"])).toBe(".omp/**");
  });

  it("keeps * and ? within one path segment", () => {
    expect(firstMatch("src/a.ts", ["src/*.ts"])).toBe("src/*.ts");
    expect(firstMatch("src/x/a.ts", ["src/*.ts"])).toBeNull();
    expect(firstMatch("P1.txt", ["P?.txt"])).toBe("P?.txt");
    expect(firstMatch("P/.txt", ["P?.txt"])).toBeNull();
  });

  it("lets every wildcard match line terminators, which Git allows in names", () => {
    for (const terminator of ["\n", "\r", "\u2028", "\u2029"]) {
      expect(firstMatch(`.github/workflows/a${terminator}b.yml`, [".github/**"])).toBe(
        ".github/**",
      );
      expect(firstMatch(`a${terminator}/scripts/x.sh`, ["**/scripts/**"])).toBe("**/scripts/**");
      expect(firstMatch(`a${terminator}b.md`, ["a*b.md"])).toBe("a*b.md");
      expect(firstMatch(`P${terminator}.txt`, ["P?.txt"])).toBe("P?.txt");
      expect(firstMatch(`tools${terminator}/x.mjs`, ["tools/**"])).toBeNull();
    }
  });

  it("treats ** inside a segment like *", () => {
    expect(firstMatch("tools/a.mjs", ["tools/a**"])).toBe("tools/a**");
    expect(firstMatch("tools/a/b.mjs", ["tools/a**"])).toBeNull();
  });

  it("treats regex characters literally", () => {
    expect(firstMatch("eslint.config.js", ["eslint.config.js"])).toBe("eslint.config.js");
    expect(firstMatch("eslintXconfigXjs", ["eslint.config.js"])).toBeNull();
    expect(firstMatch("a+b(c)$.md", ["a+b(c)$.md"])).toBe("a+b(c)$.md");
  });

  it("ignores case, because a case-insensitive checkout maps both spellings to one file", () => {
    expect(firstMatch("Tools/hooks/stop.mjs", ["tools/**"])).toBe("tools/**");
    expect(firstMatch("docs/claude.md", ["**/CLAUDE.md"])).toBe("**/CLAUDE.md");
    expect(firstMatch("tools2/x.mjs", ["tools/**"])).toBeNull();
  });

  it("returns hits in input order with the first matching pattern", () => {
    const patterns = ["tools/**", "**/tsconfig*.json"];
    expect(
      protectedFiles(["README.md", "tools/tsconfig.json", "packages/core/tsconfig.json"], patterns),
    ).toEqual([
      { file: "tools/tsconfig.json", pattern: "tools/**" },
      { file: "packages/core/tsconfig.json", pattern: "**/tsconfig*.json" },
    ]);
  });

  it("returns no hits for no files or no patterns", () => {
    expect(protectedFiles([], ["tools/**"])).toEqual([]);
    expect(protectedFiles(["tools/x.mjs"], [])).toEqual([]);
  });
});

describe("humanMergeFiles", () => {
  const files = [
    "README.md",
    "tools/x.mjs",
    "Packages/a.ts",
    "packages/a.ts",
    "packages/tsconfig.json",
  ];
  const protectedPaths = ["tools/**", "**/tsconfig*.json"];

  it("equals protectedFiles without agentPaths", () => {
    expect(humanMergeFiles(files, { protectedPaths })).toEqual(
      protectedFiles(files, protectedPaths),
    );
  });

  it("adds files outside agentPaths, matched case-sensitively, after the protected verdict", () => {
    expect(humanMergeFiles(files, { protectedPaths, agentPaths: ["packages/**"] })).toEqual([
      { file: "README.md", pattern: OUTSIDE_AGENT_PATHS },
      { file: "tools/x.mjs", pattern: "tools/**" },
      { file: "Packages/a.ts", pattern: OUTSIDE_AGENT_PATHS },
      { file: "packages/tsconfig.json", pattern: "**/tsconfig*.json" },
    ]);
  });

  it("keeps ignoring case for protected patterns inside the allowlist", () => {
    expect(
      humanMergeFiles(["packages/TSCONFIG.json"], { protectedPaths, agentPaths: ["packages/**"] }),
    ).toEqual([{ file: "packages/TSCONFIG.json", pattern: "**/tsconfig*.json" }]);
  });
});
