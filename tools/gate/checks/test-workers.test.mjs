import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WORKERS_ENV, defaultWorkers, vitestArgs, workerArgs } from "./test-workers.mjs";

const CONFIG = ["run", "--config", "vitest.config.ts"];

describe("test worker cap", () => {
  it("outside CI caps vitest at half the cores, at least 2", () => {
    expect(vitestArgs({}, 2).args).toEqual([...CONFIG, "--maxWorkers=2", "--reporter=dot"]);
    expect(vitestArgs({}, 10).args).toEqual([...CONFIG, "--maxWorkers=5", "--reporter=dot"]);
    expect(vitestArgs({}, 32).args).toEqual([...CONFIG, "--maxWorkers=16", "--reporter=dot"]);
    expect([1, 3, 11].map(defaultWorkers)).toEqual([2, 2, 5]);
  });

  it("CI=true alone is no CI: agent shells set it, so the cap stays", () => {
    expect(workerArgs({ CI: "true" }, 10).args).toEqual(["--maxWorkers=5"]);
  });

  it("in CI (GITHUB_ACTIONS=true) no cap is passed", () => {
    expect(vitestArgs({ CI: "true", GITHUB_ACTIONS: "true" }, 4).args).toEqual([
      ...CONFIG,
      "--reporter=dot",
    ]);
  });

  it(`${WORKERS_ENV} wins, in and outside CI`, () => {
    expect(workerArgs({ [WORKERS_ENV]: "3" }, 10).args).toEqual(["--maxWorkers=3"]);
    expect(workerArgs({ [WORKERS_ENV]: "12" }, 2).args).toEqual(["--maxWorkers=12"]);
    expect(workerArgs({ [WORKERS_ENV]: "1", GITHUB_ACTIONS: "true" }, 4).args).toEqual([
      "--maxWorkers=1",
    ]);
  });

  it.each(["0", "zero", "", "2.5", "-1", " 4", "50%", "007"])(
    `refuses ${WORKERS_ENV}=%j, naming the variable`,
    (value) => {
      const result = vitestArgs({ [WORKERS_ENV]: value }, 10);
      expect(result.args).toBeUndefined();
      expect(result.error).toBe(
        `${WORKERS_ENV}=${JSON.stringify(value)} is not a positive whole number of vitest workers; set it to one (for example ${WORKERS_ENV}=2) or unset it for the default (5 on this machine, vitest's own in CI)`,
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

  /** A judged tree, with a `vitest` that prints what it got and exits with `code` unless null. */
  function tree(code) {
    const root = mkdtempSync(join(tmpdir(), "aletha-test-row-"));
    temps.push(root);
    writeFileSync(join(root, "marker"), "");
    if (code === null) return root;
    const bin = join(root, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    const report = 'echo "vitest $*"; [ -f marker ] && echo "in the judged tree"';
    const color = 'echo "NO_COLOR=$NO_COLOR FORCE_COLOR=$FORCE_COLOR"';
    writeFileSync(join(bin, "vitest"), `#!/bin/sh\n${report}\n${color}\nexit ${String(code)}\n`);
    chmodSync(join(bin, "vitest"), 0o755);
    return root;
  }

  /** The row's command with `extra` over an environment without the cap's inputs. */
  function testRow(root, extra = {}) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => ![WORKERS_ENV, "GITHUB_ACTIONS"].includes(name),
      ),
    );
    return spawnSync(process.execPath, [SCRIPT, "--root", root], {
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  }

  it(`is red on a bad ${WORKERS_ENV} before vitest starts, naming the variable`, () => {
    // No vitest in the tree: had it been looked up, the output would say so.
    const result = testRow(tree(null), { [WORKERS_ENV]: "zero" });
    expect(result).toMatchObject({
      status: 1,
      stdout: `${vitestArgs({ [WORKERS_ENV]: "zero" }, availableParallelism()).error}\n`,
      stderr: "",
    });
    expect(result.stdout).toMatch(/^ALETHA_TEST_WORKERS="zero" is not a positive whole number/);
  });

  it("runs the judged tree's vitest in it, capped, colour off; red shows what it printed", () => {
    const capped = defaultWorkers(availableParallelism());
    expect(testRow(tree(3))).toMatchObject({
      status: 1,
      stdout: `vitest run --config vitest.config.ts --maxWorkers=${String(capped)} --reporter=dot\nin the judged tree\nNO_COLOR=1 FORCE_COLOR=0\n\n`,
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
});
