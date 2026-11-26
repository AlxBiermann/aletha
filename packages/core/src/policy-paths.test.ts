import { describe, expect, it } from "vitest";
import {
  OUTSIDE_AGENT_PATHS,
  humanMergeFiles,
  protectedFiles,
  unownedProtectedFiles,
} from "./index.ts";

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
    expect(firstMatch(".omp/hooks/pre/aletha.ts", [".omp/**"])).toBe(".omp/**");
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

describe("unownedProtectedFiles", () => {
  const policy = {
    protectedPaths: [
      "tools/**",
      "**/tsconfig*.json",
      "**/AGENTS.md",
      "**/scripts/**",
      "docs/prd.md",
    ],
    agentPaths: ["packages/**", "docs/**"],
  };

  it("case variant: lists a variant of a protected name inside agentPaths with its pattern", () => {
    const files = [
      "packages/x/Scripts/a.mjs",
      "packages/x/agents.md",
      "docs/PRD.md",
      "packages/cli/TSCONFIG.json",
    ];
    expect(unownedProtectedFiles(files, policy)).toEqual([
      { file: "packages/x/Scripts/a.mjs", pattern: "**/scripts/**" },
      { file: "packages/x/agents.md", pattern: "**/AGENTS.md" },
      { file: "docs/PRD.md", pattern: "docs/prd.md" },
      { file: "packages/cli/TSCONFIG.json", pattern: "**/tsconfig*.json" },
    ]);
  });

  it("case variant: every listed file needs a human by humanMergeFiles, for the same pattern", () => {
    const files = ["packages/x/Scripts/a.mjs", "docs/PRD.md", "packages/x/src/a.ts", "Tools/x"];
    const hits = unownedProtectedFiles(files, policy);
    expect(hits).toHaveLength(2);
    expect(humanMergeFiles(files, policy)).toEqual(expect.arrayContaining(hits));
  });

  it("case variant: leaves out what CODEOWNERS owns and what carries no protected name", () => {
    const owned = [
      "Tools/x.mjs",
      "tools/x.mjs",
      "Packages/x/Scripts/a.mjs",
      "packages/x/scripts/a.mjs",
      "packages/SCRIPTS/scripts/a.mjs",
      "packages/x/AGENTS.md",
      "docs/prd.md",
      "packages/x/src/a.ts",
      "docs/prd-notes.md",
    ];
    expect(unownedProtectedFiles(owned, policy)).toEqual([]);
  });

  it("case variant: one changed letter of docs/prd.md is listed in the name, owned in docs/", () => {
    const exact = "docs/prd.md";
    const variants = Array.from(exact, (char, index) =>
      char === char.toUpperCase()
        ? []
        : [`${exact.slice(0, index)}${char.toUpperCase()}${exact.slice(index + 1)}`],
    ).flat();
    expect(variants).toHaveLength(9);
    expect(unownedProtectedFiles(variants, policy).map((hit) => hit.file)).toEqual(
      variants.filter((variant) => variant.startsWith("docs/")),
    );
    expect(variants.filter((variant) => variant.startsWith("docs/"))).toHaveLength(5);
  });

  it("case variant: folds the long s and a ligature, which a file system may fold too", () => {
    const files = [
      "packages/x/t\u017fconfig.json",
      "packages/x/\u017fcripts/a",
      "packages/x/tscon\ufb01g.json",
      "docs/x/t\u00dfconfig.json",
    ];
    expect(unownedProtectedFiles(files, policy)).toEqual([
      { file: "packages/x/t\u017fconfig.json", pattern: "**/tsconfig*.json" },
      { file: "packages/x/\u017fcripts/a", pattern: "**/scripts/**" },
      { file: "packages/x/tscon\ufb01g.json", pattern: "**/tsconfig*.json" },
    ]);
    // `humanMergeFiles` asks for no human here: the `i` flag keeps each apart from its letters.
    expect(humanMergeFiles(files, policy)).toEqual([]);
  });

  it("case variant: a pattern that holds such a character itself still matches as written", () => {
    const own = { protectedPaths: ["**/\u017fecrets/**"], agentPaths: ["packages/**"] };
    const files = [
      "packages/x/\u017fECRETS/a",
      "packages/x/\u017fecrets/a",
      "packages/x/Secrets/a",
    ];
    expect(humanMergeFiles(files, own).map((hit) => hit.file)).toEqual(files.slice(0, 2));
    expect(unownedProtectedFiles(files, own)).toEqual([
      { file: "packages/x/\u017fECRETS/a", pattern: "**/\u017fecrets/**" },
    ]);
  });

  it("case variant: folds every non-ASCII character a case mapping turns into ASCII letters", () => {
    const letters = /^[a-z]+$/i;
    const folding: string[] = [];
    for (let codePoint = 0x80; codePoint <= 0x10ffff; codePoint++) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      const char = String.fromCodePoint(codePoint);
      const lower = char.toLowerCase();
      const upper = char.toUpperCase();
      const mapped = [lower, upper, lower.toUpperCase(), upper.toLowerCase()].find((form) =>
        letters.test(form),
      );
      if (mapped === undefined) continue;
      folding.push(char);
      const name = `a${mapped.toLowerCase()}z`;
      const file = `packages/a${char}z`;
      const listed = unownedProtectedFiles([file], {
        protectedPaths: [`**/${name}`],
        agentPaths: ["packages/**"],
      });
      expect(listed).toEqual([{ file, pattern: `**/${name}` }]);
    }
    expect(folding.join("")).toBe(
      "\u00df\u0131\u017f\u1e9e\u212a\ufb00\ufb01\ufb02\ufb03\ufb04\ufb05\ufb06",
    );
  });

  it("case variant: a policy without agentPaths has no unowned class", () => {
    const { protectedPaths } = policy;
    expect(unownedProtectedFiles(["packages/x/Scripts/a.mjs"], { protectedPaths })).toEqual([]);
  });
});
