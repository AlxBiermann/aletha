import { describe, expect, it } from "vitest";
import { repoFileProblems } from "./repo-files.mjs";

describe("repoFileProblems", () => {
  it("accepts a clean list", () => {
    expect(
      repoFileProblems(["AGENTS.md", "tools/gate/launch.mjs", "docs/claude-notes.md"]),
    ).toEqual([]);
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

  it("rejects a tracked node_modules path at any depth, in any case, and a node_modules link", () => {
    expect(
      repoFileProblems([
        "node_modules/coffeescript/index.js",
        "packages/cli/Node_Modules/x/package.json",
        "packages/core/node_modules",
        "docs/node_modules.md",
        "tools/my_node_modules/a.mjs",
      ]),
    ).toEqual([
      "node_modules/coffeescript/index.js: a node_modules path git lists; delete it, or untrack it with git rm -r --cached",
      "packages/cli/Node_Modules/x/package.json: a node_modules path git lists; delete it, or untrack it with git rm -r --cached",
      "packages/core/node_modules: a node_modules path git lists; delete it, or untrack it with git rm -r --cached",
    ]);
  });
});
