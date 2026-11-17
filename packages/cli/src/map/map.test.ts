import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");

function trellis(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

describe("trellis map lint", () => {
  it("accepts the repo's feature map by default", () => {
    const { code, out } = trellis(REPO_ROOT, "map", "lint");
    expect(out).toMatch(/^map lint ok: \d+ file\(s\)\n$/);
    expect(code).toBe(0);
  });

  it("finds the verify skills of the cwd and skips README.md", () => {
    const repo = join(REPO_ROOT, "fixtures/feature-map/repo");
    expect(trellis(repo, "map", "lint")).toEqual({ code: 0, out: "map lint ok: 1 file(s)\n" });
  });

  it.each([
    ["missing-section", 'no-gotchas.md:21 missing section "## Gotchas"'],
    ["placeholder", 'todo.md:13 placeholder "TODO"'],
    ["bad-status", "bad-status.md:5 status: "],
  ])("rejects fixtures/feature-map/%s with file, line, and finding", (name, finding) => {
    const dir = `fixtures/feature-map/${name}`;
    const { code, out } = trellis(REPO_ROOT, "map", "lint", dir);
    expect(code).toBe(1);
    expect(out).toContain(`${dir}/${finding}`);
    expect(out).toContain("map lint: 1 finding(s) in 1 file(s)");
  });

  it("rejects a missing directory and a directory without feature maps", () => {
    expect(trellis(REPO_ROOT, "map", "lint", "nope").code).toBe(1);
    expect(trellis(REPO_ROOT, "map", "lint", "packages")).toEqual({
      code: 1,
      out: "map lint: no feature-map files in packages\n",
    });
  });
});
