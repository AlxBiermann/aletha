import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { firstMatch, matchesAny } from "./glob.mjs";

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
    expect(matchesAny("x.json", ["**/x.json"])).toBe(true);
    expect(matchesAny("a/.hidden/b/x.json", ["**/x.json"])).toBe(true);
    expect(matchesAny(".omp/hooks/pre/trellis.ts", [".omp/**"])).toBe(true);
  });

  it("keeps * and ? within one path segment", () => {
    expect(matchesAny("src/a.ts", ["src/*.ts"])).toBe(true);
    expect(matchesAny("src/x/a.ts", ["src/*.ts"])).toBe(false);
    expect(matchesAny("P1.txt", ["P?.txt"])).toBe(true);
    expect(matchesAny("P/.txt", ["P?.txt"])).toBe(false);
  });

  it("treats regex characters literally", () => {
    expect(matchesAny("eslint.config.js", ["eslint.config.js"])).toBe(true);
    expect(matchesAny("eslintXconfigXjs", ["eslint.config.js"])).toBe(false);
  });

  it("ignores case, because a case-insensitive checkout maps both spellings to one file", () => {
    expect(matchesAny("Tools/hooks/stop.mjs", ["tools/**"])).toBe(true);
    expect(matchesAny("TOOLS/gate/run.mjs", ["tools/**"])).toBe(true);
    expect(matchesAny("docs/claude.md", ["**/CLAUDE.md"])).toBe(true);
    expect(matchesAny("tools2/x.mjs", ["tools/**"])).toBe(false);
  });

  it("with caseSensitive matches case exactly and stays anchored (agentPaths)", () => {
    const sensitive = { caseSensitive: true };
    expect(matchesAny("packages/core/src/a.ts", ["packages/**"], sensitive)).toBe(true);
    expect(matchesAny("Packages/core/src/a.ts", ["packages/**"], sensitive)).toBe(false);
    expect(matchesAny("readme.md", ["README.md"], sensitive)).toBe(false);
    expect(matchesAny("packages2/a.ts", ["packages/**"], sensitive)).toBe(false);
    expect(matchesAny("sub/README.md", ["README.md"], sensitive)).toBe(false);
    expect(matchesAny("README.md.bak", ["README.md"], sensitive)).toBe(false);
    expect(matchesAny("docs/a\nb.md", ["docs/**"], sensitive)).toBe(true);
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
