import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  existsSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ELECTRON_BOUNDARIES_PATH, parseGateConfig, readInstalled } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { runGate } from "../gate/index.ts";
import { initScratchGit } from "../testing/index.ts";
import { runInit } from "./setup/run.ts";
import { runUpdate } from "./update/run.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const GATE = ".aletha/gate.json";
const SCRATCH = mkdtempSync(join(tmpdir(), "aletha-init-electron-"));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const PACKAGE = { main: "out/main/index.js", devDependencies: { electron: "45.4.1" } };
const SOURCES = {
  "src/main/index.js": 'import { app } from "electron";\nexport const version = () => app.name;\n',
  "src/preload/index.js": 'import { contextBridge } from "electron";\ncontextBridge.x;\n',
  "src/renderer/view.js": "export const view = 1;\n",
};

function write(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** A repository with `files` after `aletha init`, and the lines of that run. */
function initialised(files: Readonly<Record<string, string>>, manifest: object = PACKAGE) {
  const dir = mkdtempSync(join(SCRATCH, "repo-"));
  write(dir, { "package.json": JSON.stringify(manifest), ...files });
  const { code, out, err } = runInit({ root: dir, repo: "acme/x" });
  expect([code, err]).toEqual([0, []]);
  return { dir, out: out.join("\n") };
}

const rowOf = (dir: string) =>
  parseGateConfig(JSON.parse(readFileSync(join(dir, GATE), "utf8"))).checks.find(
    ({ id }) => id === "boundaries",
  );

/** Links this workspace's dependency-cruiser into `dir`, as an install there would. */
function install(dir: string): void {
  const tool = join(REPO_ROOT, "node_modules/dependency-cruiser");
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
  symlinkSync(tool, join(dir, "node_modules/dependency-cruiser"));
  for (const bin of ["dependency-cruiser", "depcruise-fmt"]) {
    symlinkSync(join(tool, `bin/${bin}.mjs`), join(dir, "node_modules/.bin", bin));
  }
}

/** The shell command of the row. */
function commandOf(dir: string): string {
  const row = rowOf(dir);
  return row === undefined || "use" in row ? "" : row.run;
}

const gate = (dir: string) =>
  runGate(GATE, { cwd: dir, env: process.env, cliEntry: "unused", only: ["boundaries"] });

describe("aletha init on an Electron repository", { timeout: 60_000 }, () => {
  it("writes the rules and the row, records the file and names the package to install", () => {
    const { dir, out } = initialised(SOURCES);
    expect(out).toContain(`created: ${ELECTRON_BOUNDARIES_PATH}\n`);
    expect(out).toContain("Until dependency-cruiser is installed, boundaries is red.");
    expect(out).toMatch(
      /1\. Install aletha@\S+, eslint, eslint-plugin-aletha@\S+, dependency-cruiser as dev/,
    );
    expect(rowOf(dir)).toMatchObject({ phase: "static", group: "guardrails" });
    const { files } = readInstalled(readFileSync(join(dir, ".aletha/installed.json"), "utf8"));
    expect(Object.keys(files)).toContain(ELECTRON_BOUNDARIES_PATH);
    expect(runUpdate({ root: dir, check: true }).code).toBe(0);
  });

  it("turns the row red with the preset's message on a crossing, and green without it", async () => {
    const { dir } = initialised(SOURCES);
    install(dir);
    expect(await gate(dir)).toMatchObject({ green: true });
    write(dir, {
      "src/renderer/view.js": 'import { version } from "../main/index.js";\nversion();\n',
    });
    const crossed = await gate(dir);
    expect(crossed.green).toBe(false);
    expect(crossed.report).toContain(
      "error electron-renderer-no-main: src/renderer/view.js → src/main/index.js",
    );
    expect(crossed.report).toMatch(/Fix:\s+do\s+that\s+work\s+in\s+the\s+main\s+process/);
  });

  it.each([
    ["the page's tsconfig holds", "tsconfig.web.json", "electron-renderer-no-main"],
    ["no tsconfig holds", "aliases.json", "electron-unresolved-import"],
  ])("is red on a crossing through a path alias that %s", async (_name, config, rule) => {
    const { dir } = initialised({
      ...SOURCES,
      [config]: JSON.stringify({ compilerOptions: { paths: { "@main/*": ["./src/main/*"] } } }),
      "src/renderer/env.ts": "export type Env = string;\n",
      "src/renderer/view.js": 'import { version } from "@main/index";\nversion();\n',
    });
    install(dir);
    const { green, report } = await gate(dir);
    expect(green).toBe(false);
    expect(report).toContain(`error ${rule}: src/renderer/view.js → `);
  });

  it("leaves a package alone that package.json names and that is not installed here", async () => {
    const main = "src/main/index.js";
    const files = { ...SOURCES, [main]: `${SOURCES[main]}import("fsevents");\n` };
    const named = { ...PACKAGE, optionalDependencies: { fsevents: "2.3.3" } };
    const { dir } = initialised(files, named);
    install(dir);
    expect(await gate(dir)).toMatchObject({ green: true });
    write(dir, { "package.json": JSON.stringify(PACKAGE) });
    expect((await gate(dir)).report).toContain("error electron-unresolved-import");
  });

  it("is red when nothing of one process can be read", async () => {
    const { dir } = initialised({
      "src/main/index.js": SOURCES["src/main/index.js"],
      "src/preload/index.js": SOURCES["src/preload/index.js"],
      "src/renderer/App.svelte": '<script>import "../main/index.js";</script>\n',
    });
    install(dir);
    const { green, report } = await gate(dir);
    expect(green).toBe(false);
    expect(report).toContain('no module was read: "source": "src/renderer/');
  });

  it("plans the same for the source after a build, whether git ignores the build or not", () => {
    const built = Object.fromEntries(
      ["out", "lib"].flatMap((out) =>
        Object.keys(SOURCES).map((path) => [path.replace("src", out), ""]),
      ),
    );
    const plan = (files: Readonly<Record<string, string>>, main: string) => {
      const dir = mkdtempSync(join(SCRATCH, "built-"));
      initScratchGit({ cwd: dir, env: { PATH: process.env.PATH }, quiet: true });
      write(dir, {
        "package.json": JSON.stringify({ ...PACKAGE, main }),
        ".gitignore": "lib/\n",
        ...files,
      });
      expect(runInit({ root: dir, repo: "acme/x" }).code).toBe(0);
      return rowOf(dir);
    };
    for (const main of ["out/main/index.js", "lib/main/index.js"]) {
      const clean = plan(SOURCES, main);
      expect(clean).toBeDefined();
      expect(plan({ ...SOURCES, ...built }, main)).toEqual(clean);
    }
  });

  it("is red when a process's code is gone, with 256 crossings, and without the package", async () => {
    const { dir } = initialised(SOURCES);
    const missing = await gate(dir);
    expect(missing.green).toBe(false);
    expect(missing.report).toContain("install `dependency-cruiser` as a dev dependency");
    install(dir);
    const crossings = Object.fromEntries(
      Array.from({ length: 256 }, (_, i) => [
        `src/renderer/r${String(i)}.js`,
        'import "../main/index.js";\n',
      ]),
    );
    write(dir, crossings);
    expect(spawnSync("sh", ["-c", commandOf(dir)], { cwd: dir }).status).not.toBe(0);
    rmSync(join(dir, "src/renderer"), { recursive: true });
    const moved = await gate(dir);
    expect(moved.green).toBe(false);
    expect(moved.report).toContain("src/renderer/");
  });

  it("prints the command and the row, and writes neither, for a layout it cannot name", () => {
    const { dir, out } = initialised({ "electron/main.js": "", "src/app.js": "" });
    expect(existsSync(join(dir, ELECTRON_BOUNDARIES_PATH))).toBe(false);
    expect(rowOf(dir)).toBeUndefined();
    expect(out).toContain(
      `npx aletha gate boundaries --main '^<main folder>/' --preload '^<preload folder>/' --renderer '^<renderer folder>/' > ${ELECTRON_BOUNDARIES_PATH}`,
    );
    const [printed = ""] = /\{"id":"boundaries".*\}/.exec(out) ?? [];
    expect(() => parseGateConfig({ schema: 1, checks: [JSON.parse(printed)] })).not.toThrow();
  });

  it("leaves the repository's own dependency-cruiser config alone", () => {
    const own = "module.exports = {};\n";
    const { dir, out } = initialised({ ...SOURCES, ".dependency-cruiser.cjs": own });
    expect(readFileSync(join(dir, ".dependency-cruiser.cjs"), "utf8")).toBe(own);
    expect(out).not.toContain(".dependency-cruiser.cjs");
  });

  it("writes neither file, row nor step without electron", () => {
    const { dir, out } = initialised(SOURCES, { devDependencies: { vite: "8.0.0" } });
    expect(existsSync(join(dir, ELECTRON_BOUNDARIES_PATH))).toBe(false);
    expect(rowOf(dir)).toBeUndefined();
    expect(out).not.toMatch(/dependency-cruiser|gate boundaries/);
  });
});
