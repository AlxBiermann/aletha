import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { verifyProcessRecord } from "@trellis/core";
import type { VerifyRecordedGroup } from "@trellis/core";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupLeftovers } from "./cleanup.ts";
import { processTable, startTime } from "./ps.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const FIXTURES = join(REPO_ROOT, "fixtures/verify-skill");
const PROCESS = join(FIXTURES, "processes/app-process.mjs");
const SKILL = "/skills/verify-under-test";
/** A start time no live process has. */
const LONG_AGO = "Thu Jan 1 00:00:00 1970";

const temps: string[] = [];
const children: ChildProcess[] = [];
/** Process groups a test stranded on purpose; stopped here if the test failed before cleanup. */
const stranded: number[] = [];
const holders: Server[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  for (const pgid of stranded.splice(0)) {
    if (running(pgid)) process.kill(-pgid, "SIGKILL");
  }
  for (const holder of holders.splice(0)) holder.close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

/** A PID whose process has ended and been reaped. */
function deadPid(): number {
  return spawnSync(process.execPath, ["-e", ""]).pid;
}

/** Whether `pid` is a running process: listed by `ps` and no zombie. */
function running(pid: number): boolean {
  const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  const state = stat.stdout.trim();
  return state !== "" && !state.startsWith("Z");
}

/** Whether nothing listens on `port` of 127.0.0.1. */
function portFree(port: number): Promise<boolean> {
  const server = createServer();
  return new Promise<boolean>((done) => {
    server.once("error", () => {
      done(false);
    });
    server.listen(port, "127.0.0.1", () =>
      server.close(() => {
        done(true);
      }),
    );
  });
}

/** A process leading a group of its own, as a run's server would; resolves once it listens. */
async function leader(): Promise<{ child: ChildProcess; pid: number; ended: Promise<string> }> {
  const child = spawn(process.execPath, [PROCESS, "child"], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  children.push(child);
  const ended = new Promise<string>((done) => {
    child.on("exit", (code, signal) => {
      done(signal ?? String(code));
    });
  });
  await new Promise<void>((listening) => {
    child.stdout.once("data", () => {
      listening();
    });
  });
  if (child.pid === undefined) throw new Error("not started");
  return { child, pid: child.pid, ended };
}

/** Writes a run dir `name` into `root` as the runner does: private, marker, record. */
function runDir(
  root: string,
  name: string,
  owner: { pid: number; started: string | null },
  groups: VerifyRecordedGroup[] = [],
  skill = SKILL,
): string {
  const dir = join(root, name);
  mkdirSync(dir, { mode: 0o700 });
  const record = verifyProcessRecord(skill, owner, groups);
  writeFileSync(join(dir, ".trellis-verify-processes.json"), record, { mode: 0o600 });
  writeFileSync(join(dir, ".trellis-verify-pid"), String(owner.pid), { mode: 0o600 });
  return dir;
}

function cleanup(tempRoot: string, dryRun: boolean): string[] {
  const table = processTable();
  if (table === null) throw new Error("ps failed");
  return cleanupLeftovers({ tempRoot, skill: SKILL, table, dryRun });
}

describe("cleanupLeftovers: what earlier runs left behind, and only that", () => {
  it("lists in a dry run, then stops the recorded group and removes the dir of a gone owner", async () => {
    const root = tempDir("trellis-cleanup-test-");
    const server = await leader();
    const group = { pgid: server.pid, started: startTime(server.pid), command: "node" };
    const dir = runDir(root, "trellis-verify-a", { pid: deadPid(), started: LONG_AGO }, [group]);
    const stop = `process group ${String(server.pid)} (node) of trellis-verify-a`;
    expect(cleanup(root, true)).toEqual([
      `would stop ${stop}`,
      "would remove trellis-verify-a",
      "verify cleanup --dry-run: would stop 1 process group(s), would remove 1 temp dir(s)",
    ]);
    expect([running(server.pid), existsSync(dir)]).toEqual([true, true]);
    expect(cleanup(root, false)).toEqual([
      `stopped ${stop}`,
      "removed trellis-verify-a",
      "verify cleanup: stopped 1 process group(s), removed 1 temp dir(s)",
    ]);
    expect(await server.ended).toBe("SIGKILL");
    expect(existsSync(dir)).toBe(false);
  });

  it("never stops a process by its PID alone: another start time keeps it running", async () => {
    const root = tempDir("trellis-cleanup-test-");
    const server = await leader();
    const group = { pgid: server.pid, started: LONG_AGO, command: "node" };
    runDir(root, "trellis-verify-a", { pid: deadPid(), started: LONG_AGO }, [group]);
    expect(cleanup(root, false)).toEqual([
      "removed trellis-verify-a",
      "verify cleanup: stopped 0 process group(s), removed 1 temp dir(s)",
    ]);
    expect(running(server.pid)).toBe(true);
  });

  it("keeps the dirs and processes of a run whose owner still runs", async () => {
    const root = tempDir("trellis-cleanup-test-");
    const server = await leader();
    const group = { pgid: server.pid, started: startTime(server.pid), command: "node" };
    const owner = { pid: process.pid, started: startTime(process.pid) };
    const dir = runDir(root, "trellis-verify-a", owner, [group]);
    expect(cleanup(root, false)).toEqual([
      "verify cleanup: stopped 0 process group(s), removed 0 temp dir(s)",
    ]);
    expect([running(server.pid), existsSync(dir)]).toEqual([true, true]);
  });

  it("touches no dir without the marker or record, of another skill, or reached through a symlink", () => {
    const root = tempDir("trellis-cleanup-test-");
    const outside = tempDir("trellis-cleanup-outside-");
    const gone = { pid: deadPid(), started: LONG_AGO };
    const kept = [
      runDir(root, "trellis-verify-other-skill", gone, [], "/skills/verify-other"),
      runDir(outside, "trellis-verify-outside", gone),
      join(root, "trellis-verify-no-marker"),
      join(root, "trellis-verify-no-record"),
      runDir(root, "not-a-run", gone),
    ];
    mkdirSync(join(root, "trellis-verify-no-marker"));
    writeFileSync(join(root, "trellis-verify-no-marker/.trellis-verify-processes.json"), "{}");
    mkdirSync(join(root, "trellis-verify-no-record"));
    writeFileSync(join(root, "trellis-verify-no-record/.trellis-verify-pid"), String(gone.pid));
    symlinkSync(join(outside, "trellis-verify-outside"), join(root, "trellis-verify-link"));
    expect(cleanup(root, false)).toEqual([
      "verify cleanup: stopped 0 process group(s), removed 0 temp dir(s)",
    ]);
    expect(kept.filter((dir) => !existsSync(dir))).toEqual([]);
    expect(existsSync(join(root, "trellis-verify-link"))).toBe(true);
  });

  it("reports in the order of the folder names", () => {
    const root = tempDir("trellis-cleanup-test-");
    const gone = { pid: deadPid(), started: LONG_AGO };
    runDir(root, "trellis-verify-b", gone);
    runDir(root, "trellis-verify-a", gone);
    expect(cleanup(root, false)).toEqual([
      "removed trellis-verify-a",
      "removed trellis-verify-b",
      "verify cleanup: stopped 0 process group(s), removed 2 temp dir(s)",
    ]);
    expect(readdirSync(root)).toEqual([]);
  });

  it("trusts no folder or file another user owns or others may write", () => {
    const root = tempDir("trellis-cleanup-test-");
    const gone = { pid: deadPid(), started: LONG_AGO };
    const open = runDir(root, "trellis-verify-open-folder", gone);
    chmodSync(open, 0o777);
    const record = runDir(root, "trellis-verify-open-record", gone);
    chmodSync(join(record, ".trellis-verify-processes.json"), 0o666);
    const mine = runDir(root, "trellis-verify-mine", gone);
    const table = processTable() ?? new Map();
    const asOther = { tempRoot: root, skill: SKILL, table, dryRun: false };
    expect(cleanupLeftovers({ ...asOther, uid: (process.getuid?.() ?? 0) + 1 })).toEqual([
      "verify cleanup: stopped 0 process group(s), removed 0 temp dir(s)",
    ]);
    expect(cleanup(root, false)).toEqual([
      "removed trellis-verify-mine",
      "verify cleanup: stopped 0 process group(s), removed 1 temp dir(s)",
    ]);
    expect([existsSync(open), existsSync(record), existsSync(mine)]).toEqual([true, true, false]);
  });

  it("refuses and touches nothing when ps cannot list the processes", () => {
    const result = spawnSync(
      process.execPath,
      [BIN, "verify", "cleanup", "--skill", join(FIXTURES, "verify-ok"), "--root", FIXTURES],
      { encoding: "utf8", env: { ...process.env, PATH: "" } },
    );
    expect([result.status, result.stdout + result.stderr]).toEqual([
      1,
      "verify cleanup: ps could not list the processes, so nothing was touched\n",
    ]);
  });
});

describe("trellis verify cleanup after a run killed with SIGKILL", () => {
  it("lists, then stops the started server, which then holds nothing (its held connection closed by the kernel, its port free), and removes the run's dir", async () => {
    const parent = tempDir("trellis-cleanup-test-");
    const holder = createServer();
    holders.push(holder);
    const held = new Promise<void>((done) => {
      holder.once("connection", (socket) => {
        socket.on("error", () => undefined);
        socket.once("close", () => {
          done();
        });
        socket.resume();
      });
    });
    await new Promise<void>((listening) => holder.listen(0, "127.0.0.1", listening));
    const address = holder.address();
    const holdPort = typeof address === "object" && address !== null ? address.port : 0;
    cpSync(join(FIXTURES, "verify-ok"), join(parent, "verify-ok"), { recursive: true });
    cpSync(join(FIXTURES, "app"), join(parent, "app"), { recursive: true });
    writeFileSync(
      join(parent, "verify-ok/app.mjs"),
      [
        "export function doctor() {}",
        "export async function launch(ctx) {",
        `  const app = await ctx.start("node", [${JSON.stringify(PROCESS)}, "serve", "--hold", "${String(holdPort)}"], {`,
        String.raw`    ready: /^listening on (http:\/\/127\.0\.0\.1:\d+\/)$/,`,
        "  });",
        "  return { url: app.match[1], stop: app.stop };",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(parent, "verify-ok/drivers/counter.mjs"),
      "export default async function drive() {\n  console.log('driving');\n  await new Promise(() => {});\n}\n",
    );
    const temp = join(parent, "tmp");
    mkdirSync(temp);
    const env = { ...process.env, TMPDIR: temp };
    const target = ["--skill", "verify-ok", "--root", "app"];
    const cli = spawn(process.execPath, [BIN, "verify", "drive", "counter", ...target], {
      cwd: parent,
      env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    children.push(cli);
    let out = "";
    const closed = new Promise<void>((done) => {
      cli.on("close", () => {
        done();
      });
    });
    await Promise.race([
      closed,
      new Promise<void>((driving) => {
        cli.stdout.setEncoding("utf8").on("data", (text: string) => {
          out += text;
          if (out.includes("| driving\n")) driving();
        });
      }),
    ]);
    cli.kill("SIGKILL");
    await closed;
    const pid = Number(/^\| pid (\d+)$/m.exec(out)?.[1]);
    stranded.push(pid);
    const port = Number(/^\| port (\d+)$/m.exec(out)?.[1]);
    expect(running(pid)).toBe(true);
    expect(await portFree(port)).toBe(false);

    const verify = (args: string[]) => {
      const result = spawnSync(process.execPath, [BIN, "verify", "cleanup", ...target, ...args], {
        cwd: parent,
        env,
        encoding: "utf8",
      });
      return { code: result.status, out: result.stdout + result.stderr };
    };
    const group = `process group ${String(pid)} (node) of trellis-verify-`;
    const lineStarting = (out: string, start: string) =>
      out.split("\n").some((line) => line.startsWith(start));
    const dryRun = verify(["--dry-run"]);
    expect(dryRun.code).toBe(0);
    expect(lineStarting(dryRun.out, `would stop ${group}`)).toBe(true);
    expect(dryRun.out).toMatch(/^would remove trellis-verify-\w+$/m);
    expect(readdirSync(temp)).toHaveLength(1);
    expect([running(pid), await portFree(port)]).toEqual([true, false]);

    const done = verify([]);
    expect(done.code).toBe(0);
    expect(lineStarting(done.out, `stopped ${group}`)).toBe(true);
    expect(done.out).toMatch(
      /^verify cleanup: stopped [12] process group\(s\), removed 1 temp dir\(s\)\n$/m,
    );
    expect(readdirSync(temp)).toEqual([]);
    await held;
    expect(await portFree(port)).toBe(true);
  });
});
