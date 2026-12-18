import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";

const root = resolve(import.meta.dirname, "../../../..");
const bin = join(root, "node_modules/dependency-cruiser/bin/dependency-cruiser.mjs");
const src = "packages/cli/src";
const entry = "decide/index.ts";

function cruise(files: Record<string, string>) {
  const cwd = mkdtempSync(join(tmpdir(), "aletha-decision-isolation-"));
  const env = { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" };
  try {
    initScratchGit({ cwd, env, quiet: true });
    mkdirSync(join(cwd, src), { recursive: true });
    for (const file of [
      ".dependency-cruiser.cjs",
      "tsconfig.base.json",
      "packages/cli/package.json",
    ]) {
      copyFileSync(join(root, file), join(cwd, file));
    }
    for (const [file, code] of Object.entries({
      [entry]: "export function decide() {}",
      ...files,
    })) {
      const path = join(cwd, src, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, code);
    }
    const run = spawnSync(
      process.execPath,
      [bin, "--config", ".dependency-cruiser.cjs", "packages"],
      {
        cwd,
        env,
        encoding: "utf8",
      },
    );
    if (run.error) throw run.error;
    return { status: run.status, output: run.stdout + run.stderr };
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

const viaEntry = 'export { decide } from "../decide/index.ts";';
const packageEntry = 'export { decide } from "./decide/index.ts";';

describe("decision isolation", () => {
  it("accepts an ordinary caller of the public entry", () => {
    const run = cruise({ "report/index.ts": viaEntry, "index.ts": packageEntry });
    expect(run.status, run.output).toBe(0);
  });

  it.each(["gate", "ratchet", "map"])("rejects %s reaching the decision entry", (module) => {
    const caller = `${module}/index.ts`;
    const run = cruise({ [caller]: viaEntry });
    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("decision-isolation");
    expect(run.output).toContain(`${src}/${caller}`);
    expect(run.output).toContain(`${src}/${entry}`);
  });

  it.each([
    ["helper/index.ts", viaEntry, "../helper/index.ts"],
    ["index.ts", packageEntry, "../index.ts"],
  ] as const)("rejects a transitive import via %s", (helper, code, path) => {
    const run = cruise({
      "gate/run.ts": `import { decide } from "${path}"; decide();`,
      [helper]: code,
    });
    expect(run.status, run.output).toBe(1);
    for (const name of [
      "decision-isolation",
      `${src}/gate/run.ts`,
      `${src}/${helper}`,
      `${src}/${entry}`,
    ]) {
      expect(run.output).toContain(name);
    }
  });

  it("rejects a helper re-export from the workspace package name", () => {
    const run = cruise({
      "map/run.ts": 'import { decide } from "../helper/index.ts"; decide();',
      "helper/index.ts": 'export { decide } from "@aletha/cli";',
      "index.ts": packageEntry,
    });
    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("decision-isolation");
    expect(run.output).toContain(`${src}/map/run.ts`);
    expect(run.output).toContain(`${src}/helper/index.ts`);
    expect(run.output).toMatch(/@aletha\/cli|decide\/index\.ts/);
  });

  it("protects private decision files too, independently of cli-module-entry", () => {
    const run = cruise({
      "ratchet/run.ts": 'import "../decide/systemone.ts";',
      "decide/systemone.ts": "export const value = 1;",
    });
    expect(run.status, run.output).toBe(2);
    expect(run.output).toContain("decision-isolation");
    expect(run.output).toContain("cli-module-entry");
    expect(run.output).toContain(`${src}/ratchet/run.ts`);
    expect(run.output).toContain(`${src}/decide/systemone.ts`);
  });
});
