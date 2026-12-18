import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";

const root = resolve(import.meta.dirname, "../../../..");
const bin = join(root, "node_modules/dependency-cruiser/bin/dependency-cruiser.mjs");
const src = "packages/cli/src";
const entry = "decide/index.ts";

function cruise(files: Record<string, string>, condition?: string) {
  const cwd = mkdtempSync(join(tmpdir(), "aletha-decision-isolation-"));
  const env = { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" };
  try {
    initScratchGit({ cwd, env, quiet: true });
    mkdirSync(join(cwd, src), { recursive: true });
    for (const file of ["tsconfig.base.json", "packages/cli/package.json"]) {
      copyFileSync(join(root, file), join(cwd, file));
    }
    if (condition) {
      const helper = join(cwd, "packages/helper");
      mkdirSync(join(helper, "src"), { recursive: true });
      writeFileSync(
        join(helper, "package.json"),
        JSON.stringify({
          name: "@aletha/helper",
          type: "module",
          exports: { ".": { [condition]: "./src/index.ts", default: "./src/safe.ts" } },
        }),
      );
      writeFileSync(
        join(helper, "src/index.ts"),
        'export { decide } from "../../cli/src/index.ts";',
      );
      writeFileSync(join(helper, "src/safe.ts"), "export function decide() {}");
      const scope = join(cwd, "packages/cli/node_modules/@aletha");
      mkdirSync(scope, { recursive: true });
      symlinkSync(helper, join(scope, "helper"), "dir");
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
      [bin, "--config", join(root, ".dependency-cruiser.cjs"), "packages"],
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

  it.each(["import", "module-sync", "node-addons"])(
    "follows the Node %s condition of a linked exports-only workspace helper",
    (condition) => {
      const run = cruise(
        {
          "gate/run.ts": 'import { decide } from "@aletha/helper"; decide();',
          "index.ts": packageEntry,
        },
        condition,
      );
      expect(run.status, run.output).toBe(1);
      for (const path of [
        "decision-isolation",
        `${src}/gate/run.ts`,
        "packages/helper/src/index.ts",
        `${src}/${entry}`,
      ]) {
        expect(run.output).toContain(path);
      }
    },
  );

  it.each(['("../decide/index.ts")', '"../decide/index.ts" as const', "target"])(
    "fails closed for a helper with opaque import(%s)",
    (argument) => {
      const run = cruise({
        "gate/run.ts": 'import "../helper/index.ts";',
        "helper/index.ts": `const target = "../decide/index.ts"; await import(${argument});`,
      });
      expect(run.status, run.output).toBe(1);
      expect(run.output).toContain("decision-isolation");
      expect(run.output).toContain(`${src}/gate/run.ts`);
      expect(run.output).toContain(`${src}/helper/index.ts`);
    },
  );

  it.each([
    'import { createRequire } from "node:module"; createRequire(import.meta.url)("@aletha/cli");',
    'import { createRequire as load } from "module"; const get = load(import.meta.url); get("@aletha/cli");',
    'export { decide } from "../%64ecide/index.ts";',
    'import { decide } from "../%64ecide/index.ts"; decide();',
    'await import("../%64ecide/index.ts");',
  ])("rejects a helper with an untracked loader or encoded target: %s", (code) => {
    const run = cruise({
      "map/run.ts": 'import "../helper/index.ts";',
      "helper/index.ts": code,
      "index.ts": packageEntry,
    });
    expect(run.status, run.output).toBeGreaterThan(0);
    expect(run.output).toContain("decision-isolation");
    expect(run.output).toContain(`${src}/map/run.ts`);
    expect(run.output).toContain(`${src}/helper/index.ts`);
  });

  it.each([".private.ts", ".private/load.ts"])("checks hidden helper %s", (hidden) => {
    const run = cruise({
      "gate/run.ts": 'import "../helper/index.ts";',
      "helper/index.ts": `export * from "./${hidden}";`,
      [`helper/${hidden}`]: 'const entry = "@aletha/cli"; await import(entry);',
      "index.ts": packageEntry,
    });
    expect(run.status, run.output).toBeGreaterThan(0);
    expect(run.output).toContain("decision-isolation");
    expect(run.output).toContain(`${src}/helper/${hidden}`);
  });

  it("permits only direct literal tool calls through the Stage 0 test loader", () => {
    const loader = `const stage0 = (path: string) => import(pathToFileURL(join(REPO_ROOT, path)).href);
      await stage0("tools/a.mjs");`;
    const control = cruise({ "gate/test.test.ts": loader });
    expect(control.status, control.output).toBe(0);
    const run = cruise({
      "gate/test.test.ts": `${loader} const load = stage0; await load("packages/cli/src/decide/index.ts");`,
    });
    expect(run.status, run.output).toBeGreaterThan(0);
    expect(run.output).toContain("decision-isolation");
    expect(run.output).toContain(`${src}/gate/test.test.ts`);
  });

  it.each(["tools", "fixtures"])("rejects an opaque decision bridge under %s", (folder) => {
    const run = cruise({
      "gate/run.ts": 'import "../helper/index.ts";',
      "helper/index.ts": `export * from "../../../../${folder}/bridge.mjs";`,
      [`../../../${folder}/bridge.mjs`]:
        'const entry = "../packages/cli/src/index.ts"; export const { decide } = await import(entry);',
      "index.ts": packageEntry,
    });
    expect(run.status, run.output).toBeGreaterThan(0);
    expect(run.output).toContain("decision-isolation");
    expect(run.output).toContain(`${src}/gate/run.ts`);
    expect(run.output).toContain(`${folder}/bridge.mjs`);
  });

  it("rejects an opaque import in a protected module itself", () => {
    const run = cruise({ "map/run.ts": 'await import(("../decide/index.ts"));' });
    expect(run.status, run.output).toBeGreaterThan(0);
    expect(run.output).toContain("decision-isolation");
    expect(run.output).toContain(`${src}/map/run.ts`);
  });

  it("does not exempt file URLs in protected tests that load the decision entry", () => {
    const run = cruise({
      "gate/helpers.test.ts":
        'await import(pathToFileURL(join(REPO_ROOT, "packages/cli/src/decide/index.ts")).href);',
    });
    expect(run.status, run.output).toBeGreaterThan(0);
    expect(run.output).toContain("decision-isolation");
    expect(run.output).toContain(`${src}/gate/helpers.test.ts`);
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
