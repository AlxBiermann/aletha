import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WORKERS_ENV, vitestArgs, workerArgs } from "./test-workers.mjs";

const CONFIG = ["run", "--config", "vitest.config.ts"];

describe("test worker count", () => {
  it("outside CI passes no cap: vitest's own number", () => {
    expect(vitestArgs({}).args).toEqual([...CONFIG, "--reporter=dot"]);
  });

  it("CI=true alone changes nothing", () => {
    expect(workerArgs({ CI: "true" }).args).toEqual([]);
  });

  it("in CI (GITHUB_ACTIONS=true) no cap is passed", () => {
    expect(vitestArgs({ CI: "true", GITHUB_ACTIONS: "true" }).args).toEqual([
      ...CONFIG,
      "--reporter=dot",
    ]);
  });

  it(`${WORKERS_ENV} wins, in and outside CI`, () => {
    expect(workerArgs({ [WORKERS_ENV]: "3" }).args).toEqual(["--maxWorkers=3"]);
    expect(workerArgs({ [WORKERS_ENV]: "12" }).args).toEqual(["--maxWorkers=12"]);
    expect(workerArgs({ [WORKERS_ENV]: "1", GITHUB_ACTIONS: "true" }).args).toEqual([
      "--maxWorkers=1",
    ]);
  });

  it.each(["0", "zero", "", "2.5", "-1", " 4", "50%", "007"])(
    `refuses ${WORKERS_ENV}=%j, naming the variable`,
    (value) => {
      const result = vitestArgs({ [WORKERS_ENV]: value });
      expect(result.args).toBeUndefined();
      expect(result.error).toBe(
        `${WORKERS_ENV}=${JSON.stringify(value)} is not a positive whole number of vitest workers; set it to one (for example ${WORKERS_ENV}=2) or unset it for vitest's own number, one less than the cores`,
      );
    },
  );
});

describe("the test row: node tools/gate/checks/test.mjs --root <dir>", () => {
  const SCRIPT = join(import.meta.dirname, "test.mjs");
  const temps = [];
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function temp(prefix) {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    temps.push(dir);
    return dir;
  }

  /** A judged tree whose `vitest` runs `script` (a shell script), or none when it is null. */
  function treeWith(script) {
    const root = temp("aletha-test-row-");
    writeFileSync(join(root, "marker"), "");
    if (script === null) return root;
    const bin = join(root, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "vitest"), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, "vitest"), 0o755);
    return root;
  }

  /** A judged tree, with a `vitest` that prints what it got and exits with `code` unless null. */
  function tree(code) {
    if (code === null) return treeWith(null);
    const report = 'echo "vitest $*"; [ -f marker ] && echo "in the judged tree"';
    const color = 'echo "NO_COLOR=$NO_COLOR FORCE_COLOR=$FORCE_COLOR"';
    return treeWith(`${report}\n${color}\nexit ${String(code)}`);
  }

  /**
   * The row's environment: `extra` over this process's without the worker count's inputs. The
   * row's lock lives under `TMPDIR`, the tree by default: under the shared temp dir it would wait
   * for the lock the `test` row running this suite holds.
   */
  function rowEnv(root, extra) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => ![WORKERS_ENV, "GITHUB_ACTIONS"].includes(name),
      ),
    );
    return { ...env, TMPDIR: root, ...extra };
  }

  /** The row's command with `extra` over its environment (`rowEnv`). */
  function testRow(root, extra = {}) {
    return spawnSync(process.execPath, [SCRIPT, "--root", root], {
      encoding: "utf8",
      env: rowEnv(root, extra),
    });
  }

  /** `testRow` as a child that runs beside others; resolves with its exit code. */
  function testRowAsync(root, extra) {
    return new Promise((done, failed) => {
      const child = spawn(process.execPath, [SCRIPT, "--root", root], {
        env: rowEnv(root, extra),
        stdio: "ignore",
      });
      child.on("error", failed);
      child.on("close", done);
    });
  }

  it(`is red on a bad ${WORKERS_ENV} before vitest starts, naming the variable`, () => {
    // No vitest in the tree: had it been looked up, the output would say so.
    const result = testRow(tree(null), { [WORKERS_ENV]: "zero" });
    expect(result).toMatchObject({
      status: 1,
      stdout: `${vitestArgs({ [WORKERS_ENV]: "zero" }).error}\n`,
      stderr: "",
    });
    expect(result.stdout).toMatch(/^ALETHA_TEST_WORKERS="zero" is not a positive whole number/);
  });

  it("runs the judged tree's vitest in it, uncapped, colour off; red shows what it printed", () => {
    expect(testRow(tree(3))).toMatchObject({
      status: 1,
      stdout: `vitest run --config vitest.config.ts --reporter=dot\nin the judged tree\nNO_COLOR=1 FORCE_COLOR=0\n\n`,
      stderr: "",
    });
    expect(testRow(tree(1), { [WORKERS_ENV]: "3", GITHUB_ACTIONS: "true" }).stdout).toMatch(
      /^vitest run --config vitest\.config\.ts --maxWorkers=3 --reporter=dot\n/,
    );
    expect(testRow(tree(1), { GITHUB_ACTIONS: "true" }).stdout).toMatch(
      /^vitest run --config vitest\.config\.ts --reporter=dot\n/,
    );
  });

  it("exits 0 and prints nothing when vitest passes", () => {
    expect(testRow(tree(0))).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  it("is red when the judged tree has no vitest, and names it", () => {
    const root = tree(null);
    expect(testRow(root)).toMatchObject({
      status: 1,
      stdout: `${root}/node_modules/.bin/vitest not found; run \`pnpm install\` in ${root}\n`,
    });
  });

  it("runs two rows started at once one after the other", async () => {
    const shared = temp("aletha-test-lock-");
    const order = join(shared, "order");
    const script = `printf 'start ' >> "${order}"\nsleep 1\nprintf 'end ' >> "${order}"`;
    const codes = await Promise.all(
      [treeWith(script), treeWith(script)].map((root) => testRowAsync(root, { TMPDIR: shared })),
    );
    expect(codes).toEqual([0, 0]);
    expect(readFileSync(order, "utf8").trim()).toBe("start end start end");
  });
});
