import { describe, expect, it } from "vitest";
import { repoFileProblems } from "./repo-files.mjs";

describe("repoFileProblems", () => {
  it("accepts a clean list", () => {
    expect(repoFileProblems(["AGENTS.md", "tools/gate/run.mjs", "docs/claude-notes.md"])).toEqual(
      [],
    );
  });

  it("rejects a CLAUDE.md anywhere, in any case", () => {
    expect(repoFileProblems(["AGENTS.md", "CLAUDE.md", "docs/Claude.MD"])).toEqual([
      "CLAUDE.md: agent instructions file read instead of AGENTS.md",
      "docs/Claude.MD: agent instructions file read instead of AGENTS.md",
    ]);
  });

  it("rejects paths that differ only by case and names both", () => {
    expect(repoFileProblems(["tools/hooks/stop.mjs", "TOOLS/hooks/stop.mjs", "README.md"])).toEqual(
      ["paths differ only by case: TOOLS/hooks/stop.mjs, tools/hooks/stop.mjs"],
    );
  });

  it("does not report a path listed twice as a collision", () => {
    expect(repoFileProblems(["a.md", "a.md"])).toEqual([]);
  });
});
