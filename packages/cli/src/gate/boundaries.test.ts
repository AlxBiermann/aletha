import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { electronBoundaries } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

const LAYOUT = { main: "^app/main/", preload: "^app/preload\\.ts$", renderer: "^app/ui/" };
const FLAGS = Object.entries(LAYOUT).flatMap(([role, regex]) => [`--${role}`, regex]);
const SCRATCH = mkdtempSync(join(tmpdir(), "aletha-boundaries-"));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("aletha gate boundaries", () => {
  it("prints a config that a folder without @aletha/core loads, with the preset's rules", () => {
    const { status, stdout, stderr } = runCli(["gate", "boundaries", ...FLAGS]);
    expect([status, stderr]).toEqual([0, ""]);
    const file = join(SCRATCH, "dependency-cruiser.cjs");
    writeFileSync(file, stdout);
    const print = `JSON.stringify(require(${JSON.stringify(file)}))`;
    const loaded = spawnSync(process.execPath, ["-p", print], { cwd: SCRATCH, encoding: "utf8" });
    const { forbidden, options } = JSON.parse(loaded.stdout) as {
      forbidden: { name: string; from: object }[];
      options: object;
    };
    expect(forbidden.slice(0, -1)).toEqual(electronBoundaries(LAYOUT));
    expect(forbidden.at(-1)).toMatchObject({
      name: "electron-unresolved-import",
      from: { path: Object.values(LAYOUT) },
    });
    expect(options).toMatchObject({ builtInModules: { add: ["electron"] } });
    expect(options).not.toHaveProperty("tsConfig");
  });

  it("names the tsconfig of --ts-config", () => {
    const { stdout } = runCli(["gate", "boundaries", ...FLAGS, "--ts-config", "tsconfig.web.json"]);
    expect(stdout).toContain('fileName: "tsconfig.web.json"');
  });

  it("adds the shared-code rules with --shared", () => {
    const { stdout } = runCli(["gate", "boundaries", ...FLAGS, "--shared", "^app/shared/"]);
    expect(stdout.match(/name: "electron-shared-[a-z-]+"/g)).toHaveLength(2);
  });

  it("names a pattern that does not compile and a missing one, and prints no config", () => {
    const bad = runCli(["gate", "boundaries", "--main", "(", ...FLAGS.slice(2)]);
    expect(bad).toMatchObject({
      status: 1,
      stdout: "",
      stderr: "gate boundaries: --main: is not a valid regular expression\n",
    });
    const missing = runCli(["gate", "boundaries", ...FLAGS.slice(2)]);
    expect(missing).toMatchObject({ status: 1, stdout: "" });
    expect(missing.stderr).toContain("--main");
  });
});
