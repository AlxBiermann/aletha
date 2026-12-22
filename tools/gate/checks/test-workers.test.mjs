import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LOCK_NAME } from "./test-lock.mjs";
import { WORKERS_ENV, defaultWorkers, vitestArgs, workerArgs } from "./test-workers.mjs";

const CONFIG = ["run", "--config", "vitest.config.ts"];
const QUIET = "--silent=passed-only";

describe("test worker count", () => {
  it("outside CI gives vitest 70 % of the cores, at least 2", () => {
    expect(vitestArgs({}, 2).args).toEqual([...CONFIG, "--maxWorkers=2", "--reporter=dot", QUIET]);
    expect(vitestArgs({}, 10).args).toEqual([...CONFIG, "--maxWorkers=7", "--reporter=dot", QUIET]);
    expect(vitestArgs({}, 32).args).toEqual([
      ...CONFIG,
      "--maxWorkers=23",
      "--reporter=dot",
      QUIET,
    ]);
    expect([1, 3, 4, 8].map(defaultWorkers)).toEqual([2, 3, 3, 6]);
  });

  it("CI=true alone is no CI: agent shells set it, so the count stays", () => {
    expect(workerArgs({ CI: "true" }, 10).args).toEqual(["--maxWorkers=7"]);
  });

  it("in CI (GITHUB_ACTIONS=true) no count is passed", () => {
    expect(vitestArgs({ CI: "true", GITHUB_ACTIONS: "true" }, 4).args).toEqual([
      ...CONFIG,
      "--reporter=dot",
      QUIET,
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
        `${WORKERS_ENV}=${JSON.stringify(value)} is not a positive whole number of vitest workers; set it to one (for example ${WORKERS_ENV}=2) or unset it for the default (7 on this machine, vitest's own in CI)`,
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

  /**
   * `testRow` as a child that runs beside others; resolves with its exit code and its stderr.
   * `said()` is called when the child first writes to stderr.
   */
  function testRowAsync(root, extra, said = () => {}) {
    return new Promise((done, failed) => {
      const child = spawn(process.execPath, [SCRIPT, "--root", root], {
        env: rowEnv(root, extra),
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (text) => {
        if (stderr === "") said();
        stderr += text;
      });
      child.on("error", failed);
      child.on("close", (code) => {
        done({ code, stderr });
      });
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

  it("runs the judged tree's vitest in it, with its worker count, colour off; red shows what it printed", () => {
    const workers = defaultWorkers(availableParallelism());
    expect(testRow(tree(3))).toMatchObject({
      status: 1,
      stdout: `vitest run --config vitest.config.ts --maxWorkers=${String(workers)} --reporter=dot --silent=passed-only\nin the judged tree\nNO_COLOR=1 FORCE_COLOR=0\n\n`,
      stderr: "",
    });
    expect(testRow(tree(1), { [WORKERS_ENV]: "3", GITHUB_ACTIONS: "true" }).stdout).toMatch(
      /^vitest run --config vitest\.config\.ts --maxWorkers=3 --reporter=dot --silent=passed-only\n/,
    );
    expect(testRow(tree(1), { GITHUB_ACTIONS: "true" }).stdout).toMatch(
      /^vitest run --config vitest\.config\.ts --reporter=dot --silent=passed-only\n/,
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

  /** A judged tree with this repository's real vitest over one test file, `source`. */
  function vitestTree(source) {
    const vitest = join(import.meta.dirname, "../../../node_modules/.bin/vitest");
    const root = treeWith(`exec "${vitest}" "$@"`);
    const config = 'export default { test: { globals: true, include: ["probe.test.mjs"] } };\n';
    writeFileSync(join(root, "vitest.config.ts"), config);
    writeFileSync(join(root, "probe.test.mjs"), source);
    return root;
  }

  const LONG_REPORT =
    'it("passes and reports", () => { for (let i = 0; i < 60; i += 1) console.log("report line", i); });\n';

  it("failure excerpt: a passing test's long report does not push the failed assertion out of the 40 lines", () => {
    const failing =
      'it("names the culprit", () => { console.log("its own log"); expect("got MARKER-1181").toBe("want"); });\n';
    const red = testRow(vitestTree(LONG_REPORT + failing));
    expect(red.status).toBe(1);
    const excerpt = red.stdout.split("\n").slice(0, 40).join("\n");
    expect(excerpt).toContain("names the culprit");
    expect(excerpt).toContain("MARKER-1181");
    expect(excerpt).toContain("its own log");
    expect(red.stdout).not.toContain("report line");
    expect(testRow(vitestTree(LONG_REPORT))).toMatchObject({ status: 0, stdout: "" });
  });

  it("failure excerpt: an unhandled error next to a passing report is red and shown", () => {
    const stray =
      'it("leaves a rejection", () => { void Promise.reject(new Error("STRAY-1181")); });\n';
    const red = testRow(vitestTree(LONG_REPORT + stray));
    expect(red.status).toBe(1);
    expect(red.stdout.split("\n").slice(0, 40).join("\n")).toContain("STRAY-1181");
  });

  it("runs two rows started at once one after the other", async () => {
    const shared = temp("aletha-test-lock-");
    const order = join(shared, "order");
    const script = `printf 'start ' >> "${order}"\nsleep 1\nprintf 'end ' >> "${order}"`;
    const rows = await Promise.all(
      [treeWith(script), treeWith(script)].map((root) => testRowAsync(root, { TMPDIR: shared })),
    );
    // What a waiting row says is pinned by the next test, which holds the lock itself.
    expect(rows.map(({ code }) => code)).toEqual([0, 0]);
    expect(readFileSync(order, "utf8").trim()).toBe("start end start end");
  });

  it("says what it waits for while a live holder has the lock, then runs", async () => {
    const shared = temp("aletha-test-lock-");
    const lock = join(shared, LOCK_NAME);
    // This process holds the lock until the row has said that it waits.
    mkdirSync(lock);
    writeFileSync(join(lock, "pid"), String(process.pid));
    const release = () => {
      rmSync(lock, { recursive: true });
    };
    expect(await testRowAsync(tree(0), { TMPDIR: shared }, release)).toEqual({
      code: 0,
      stderr: `test: waiting for the suite of another gate on this machine (lock ${lock}, holder pid ${String(process.pid)})\n`,
    });
  });
});
