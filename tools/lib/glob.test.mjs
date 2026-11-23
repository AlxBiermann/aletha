import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { firstMatch } from "./glob.mjs";

// The cases shared with the product matcher (`packages/core/src/policy-paths.ts`), which
// `packages/cli/src/gate/protected-paths-cases.test.ts` runs against both matchers.
const { groups } = JSON.parse(
  readFileSync(join(import.meta.dirname, "../../fixtures/protected-paths/cases.json"), "utf8"),
);

describe.each(groups)("shared cases: $name", ({ patterns, cases }) => {
  it("gives the expected first match", () => {
    expect(cases.map(({ file }) => firstMatch(file, patterns))).toEqual(
      cases.map(({ match }) => match),
    );
  });
});

describe("glob", () => {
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

  it("treats regex characters literally", () => {
    expect(firstMatch("eslint.config.js", ["eslint.config.js"])).toBe("eslint.config.js");
    expect(firstMatch("eslintXconfigXjs", ["eslint.config.js"])).toBeNull();
  });

  it("ignores case, because a case-insensitive checkout maps both spellings to one file", () => {
    expect(firstMatch("Tools/hooks/stop.mjs", ["tools/**"])).toBe("tools/**");
    expect(firstMatch("TOOLS/gate/run.mjs", ["tools/**"])).toBe("tools/**");
    expect(firstMatch("docs/claude.md", ["**/CLAUDE.md"])).toBe("**/CLAUDE.md");
    expect(firstMatch("tools2/x.mjs", ["tools/**"])).toBeNull();
  });

  it("with caseSensitive matches case exactly and stays anchored (agentPaths)", () => {
    const sensitive = { caseSensitive: true };
    expect(firstMatch("packages/core/src/a.ts", ["packages/**"], sensitive)).toBe("packages/**");
    expect(firstMatch("Packages/core/src/a.ts", ["packages/**"], sensitive)).toBeNull();
    expect(firstMatch("readme.md", ["README.md"], sensitive)).toBeNull();
    expect(firstMatch("packages2/a.ts", ["packages/**"], sensitive)).toBeNull();
    expect(firstMatch("sub/README.md", ["README.md"], sensitive)).toBeNull();
    expect(firstMatch("README.md.bak", ["README.md"], sensitive)).toBeNull();
    expect(firstMatch("docs/a\nb.md", ["docs/**"], sensitive)).toBe("docs/**");
  });

  it("caches the two modes apart", () => {
    expect(firstMatch("Tools/x", ["tools/**"])).toBe("tools/**");
    expect(firstMatch("Tools/x", ["tools/**"], { caseSensitive: true })).toBeNull();
    expect(firstMatch("Tools/x", ["tools/**"])).toBe("tools/**");
  });
  it("returns the first matching pattern", () => {
    expect(firstMatch("tools/tsconfig.json", ["tools/**", "**/tsconfig*.json"])).toBe("tools/**");
    expect(firstMatch("README.md", ["tools/**"])).toBeNull();
  });
});
