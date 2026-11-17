import { describe, expect, it } from "vitest";
import { firstMatch, matchesAny } from "./glob.mjs";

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

  it("returns the first matching pattern", () => {
    expect(firstMatch("tools/tsconfig.json", ["tools/**", "**/tsconfig*.json"])).toBe("tools/**");
    expect(firstMatch("README.md", ["tools/**"])).toBeNull();
  });
});
