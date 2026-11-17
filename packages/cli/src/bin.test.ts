import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGE_DIR = resolve(import.meta.dirname, "..");
const REPO_ROOT = resolve(PACKAGE_DIR, "../..");
const BIN = join(PACKAGE_DIR, "src/bin.ts");

function trellis(...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd: REPO_ROOT, encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

describe("trellis", () => {
  it("prints the package version", () => {
    const { version } = JSON.parse(readFileSync(join(PACKAGE_DIR, "package.json"), "utf8")) as {
      version: string;
    };
    expect(trellis("--version")).toEqual({ code: 0, out: `${version}\n` });
  });

  it("rejects an unknown command", () => {
    const { code, out } = trellis("nope");
    expect(code).toBe(1);
    expect(out).toContain("unknown command");
  });
});

describe("trellis policy check", () => {
  it("accepts the repo policy by default", () => {
    expect(trellis("policy", "check")).toEqual({
      code: 0,
      out: "policy ok: .trellis/policy.json\n",
    });
  });

  it("rejects a policy without protectedPaths and names the key", () => {
    const fixture = "packages/cli/fixtures/policy-no-protected-paths.json";
    const { code, out } = trellis("policy", "check", fixture);
    expect(code).toBe(1);
    expect(out).toContain(`policy invalid: ${fixture}`);
    expect(out).toMatch(/^ {2}protectedPaths: /m);
  });

  it("rejects a missing file", () => {
    const { code, out } = trellis("policy", "check", "does-not-exist.json");
    expect(code).toBe(1);
    expect(out).toContain("policy invalid: does-not-exist.json");
  });
});
