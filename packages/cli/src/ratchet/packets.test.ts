import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lintTaskBody, parseTaskFile } from "@aletha/core";
import type { WorkPacket } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const BASELINE = ".aletha/baseline.json";
const COUNTS = {
  "src/a.ts": { complexity: 3 },
  "src/big.ts": { complexity: 12 },
  "lib/[id].ts": { "ast-grep/go/no-comments": 1 },
};

const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CEILING_DIRECTORIES: tmpdir(),
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A folder with a baseline of `counts` and `files`; no git repository. */
function folder(counts: object, files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-packets-"));
  temps.push(dir);
  const texts = { [BASELINE]: JSON.stringify({ schema: 1, counts }), ...files };
  for (const [path, text] of Object.entries(texts)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** Commits everything in `dir` twice, `lib/[id].ts` changed in the second commit. */
function withHistory(dir: string): string {
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  const commit = () => {
    for (const args of [
      ["add", "-A"],
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "x"],
    ]) {
      const { status, stderr } = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
      if (status !== 0) throw new Error(stderr);
    }
  };
  commit();
  writeFileSync(join(dir, "lib/[id].ts"), "changed\n");
  commit();
  return dir;
}

const packets = (dir: string, ...args: string[]) =>
  runCli(["ratchet", "packets", ...args], { cwd: dir, env: ENV });

describe("aletha ratchet packets", () => {
  it("prints the packets with their rules, the known fix and the totals", () => {
    const { status, stdout, stderr } = packets(folder(COUNTS));
    expect(status).toBe(0);
    expect(stdout).toMatch(/^packet-[0-9a-f]{10}: 12 violations in 1 file\n {2}src\/big\.ts\n/);
    expect(stdout).toMatch(/ast-grep\/go\/no-comments: 1\. Fix: say it in code/);
    expect(stdout).toMatch(/\nratchet packets: 3 packet\(s\), 16 violation\(s\)\n$/);
    expect(stderr).toMatch(/^ratchet packets: ordered by violations alone: /);
  });

  it("puts the files of the history's hotspots first and finds the tests git lists", () => {
    const dir = withHistory(folder(COUNTS, { "lib/[id].ts": "a\n", "src/a.test.ts": "b\n" }));
    const { stdout, stderr } = packets(dir, "--format", "json");
    expect(stderr).toBe("");
    const { packets: made } = JSON.parse(stdout) as { packets: WorkPacket[] };
    expect(made.map(({ files, changes, tests }) => [files, changes, tests])).toEqual([
      [["lib/[id].ts"], 1, []],
      [["src/big.ts"], 0, []],
      [["src/a.ts"], 0, ["src/a.test.ts"]],
    ]);
  });

  it("writes a task file per packet that aletha task new accepts, and changes nothing else", () => {
    const dir = folder(COUNTS, {
      ".aletha/gate.json": JSON.stringify({
        schema: 1,
        checks: [
          {
            id: "ratchet",
            run: "x",
            fix: "create it with `eslint && npx aletha ratchet update --init --eslint-json r`; lower it with `eslint && npx aletha ratchet update --eslint-json r`",
          },
        ],
      }),
    });
    const before = readFileSync(join(dir, BASELINE), "utf8");
    const { status, stdout } = packets(dir, "--format", "tasks", "--out", "tasks");
    expect(status).toBe(0);
    const names = readdirSync(join(dir, "tasks"));
    expect(stdout.trim().split("\n").sort()).toEqual(names.map((name) => `tasks/${name}`).sort());
    expect(names).toHaveLength(3);
    for (const name of names) {
      const text = readFileSync(join(dir, "tasks", name), "utf8");
      const task = parseTaskFile(text);
      expect(lintTaskBody(task?.body ?? "", task?.bodyStart)).toEqual([]);
      expect(text).toContain("`eslint && npx aletha ratchet update --eslint-json r`");
      expect(text).toContain("`npx aletha gate run --phase static`");
    }
    expect(readFileSync(join(dir, BASELINE), "utf8")).toBe(before);
    expect(packets(dir, "--format", "tasks", "--out", "tasks").status).toBe(0);
  });

  it("replaces no file that is there with another text", () => {
    const dir = folder({ "src/a.ts": { complexity: 1 } });
    packets(dir, "--format", "tasks", "--out", "tasks");
    const [name = ""] = readdirSync(join(dir, "tasks"));
    writeFileSync(join(dir, "tasks", name), "mine\n");
    const again = packets(dir, "--format", "tasks", "--out", "tasks");
    expect(again.status).toBe(1);
    expect(again.stderr).toContain(`tasks/${name} is there with another text`);
    expect(readFileSync(join(dir, "tasks", name), "utf8")).toBe("mine\n");
  });

  it("refuses an --out it cannot write into, naming it", () => {
    const dir = folder({ "src/a.ts": { complexity: 1 } });
    writeFileSync(join(dir, "taken"), "");
    const { status, stdout, stderr } = packets(dir, "--format", "tasks", "--out", "taken");
    expect([status, stdout]).toEqual([1, ""]);
    expect(stderr).toMatch(/\nratchet packets: cannot write into taken: .*\nfix: name a folder/);
  });

  it("the baseline criterion of a task fails while an entry is left and passes without it", () => {
    const dir = folder({ "it's/a.ts": { complexity: 1 } });
    packets(dir, "--format", "tasks", "--out", "tasks");
    const [name = ""] = readdirSync(join(dir, "tasks"));
    const text = readFileSync(join(dir, "tasks", name), "utf8");
    const command = /has no entry for the files: `(.+)` exits 0\./.exec(text)?.[1] ?? "";
    const run = () => spawnSync("sh", ["-c", command], { cwd: dir }).status;
    writeFileSync(join(dir, BASELINE), '{\n  "counts": {\n    "it\'s/a.ts": {\n');
    expect(run()).toBe(1);
    writeFileSync(join(dir, BASELINE), '{\n  "counts": {}\n}\n');
    expect(run()).toBe(0);
    rmSync(join(dir, BASELINE));
    expect(run()).toBe(1);
  });

  it("says so when the baseline is empty, and refuses a missing or invalid one and bad options", () => {
    expect(packets(folder({}))).toMatchObject({
      status: 0,
      stdout: "ratchet packets: .aletha/baseline.json is empty: nothing is left to fix\n",
      stderr: "",
    });
    const none = folder({});
    rmSync(join(none, BASELINE));
    expect(packets(none).stderr).toMatch(/^ratchet packets: cannot read \.aletha\/baseline\.json/);
    const bad = folder({ "/a.ts": { r: 1 } });
    expect(packets(bad)).toMatchObject({ status: 1, stdout: "" });
    for (const args of [
      ["--max-files", "0"],
      ["--format", "tasks"],
      ["--out", "x"],
    ]) {
      expect([args, packets(folder(COUNTS), ...args).status]).toEqual([args, 1]);
    }
  });
});
