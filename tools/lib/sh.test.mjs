import { describe, expect, it } from "vitest";
import { run } from "./sh.mjs";

describe("run streams", () => {
  it("keeps stdout and stderr apart and joins them in out", () => {
    const result = run("sh", ["-c", "echo a; echo b >&2"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("a\n");
    expect(result.stderr).toBe("b\n");
    expect(result.out).toBe("a\nb\n");
  });

  it("reports the exit code and keeps the streams of a failing command", () => {
    const result = run("sh", ["-c", "echo a; echo b >&2; exit 3"]);
    expect(result).toEqual({ code: 3, stdout: "a\n", stderr: "b\n", out: "a\nb\n" });
  });

  it("puts a spawn error into out only, never into stdout", () => {
    const result = run("trellis-no-such-binary-48", []);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.out).toMatch(/trellis-no-such-binary-48: .*ENOENT/);
  });

  it("puts a timeout note into out only, with code 124", () => {
    const result = run("sh", ["-c", "echo a; sleep 5"], { timeout: 200 });
    expect(result.code).toBe(124);
    expect(result.stdout).toBe("a\n");
    expect(result.out).toMatch(/timed out after 200 ms$/);
  });
});
