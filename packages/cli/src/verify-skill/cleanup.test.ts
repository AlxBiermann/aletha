import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
import { verifyProcessRecord } from "@aletha/core";
import type { VerifyRecordedGroup } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupLeftovers } from "./cleanup.ts";
import { processTable, startTime } from "./ps.ts";
import { runEnvironment } from "./run.ts";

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
  writeFileSync(join(dir, ".aletha-verify-processes.json"), record, { mode: 0o600 });
  writeFileSync(join(dir, ".aletha-verify-pid"), String(owner.pid), { mode: 0o600 });
  return dir;
}

/** The CLI the cleanup closes a recorded session with: this checkout's, from its sources. */
const CLI = { node: process.execPath, script: BIN };

function cleanupReport(tempRoot: string, dryRun: boolean, env: NodeJS.ProcessEnv = process.env) {
  const table = processTable();
  if (table === null) throw new Error("ps failed");
  return cleanupLeftovers({ tempRoot, skill: SKILL, table, dryRun, cli: CLI, env });
}

function cleanup(tempRoot: string, dryRun: boolean): string[] {
  return cleanupReport(tempRoot, dryRun).lines;
}

describe("cleanupLeftovers: what earlier runs left behind, and only that", () => {
  it("lists in a dry run, then stops the recorded group and removes the dir of a gone owner", async () => {
    const root = tempDir("aletha-cleanup-test-");
    const server = await leader();
    const group = { pgid: server.pid, started: startTime(server.pid), command: "node" };
    const dir = runDir(root, "aletha-verify-a", { pid: deadPid(), started: LONG_AGO }, [group]);
    const stop = `process group ${String(server.pid)} (node) of aletha-verify-a`;
    expect(cleanup(root, true)).toEqual([
      `would stop ${stop}`,
      "would remove aletha-verify-a",
      "verify cleanup --dry-run: would stop 1 process group(s), would remove 1 temp dir(s)",
    ]);
    expect([running(server.pid), existsSync(dir)]).toEqual([true, true]);
    expect(cleanup(root, false)).toEqual([
      `stopped ${stop}`,
      "removed aletha-verify-a",
      "verify cleanup: stopped 1 process group(s), removed 1 temp dir(s)",
    ]);
    expect(await server.ended).toBe("SIGKILL");
    expect(existsSync(dir)).toBe(false);
  });

  it("never stops a process by its PID alone: another start time keeps it running", async () => {
    const root = tempDir("aletha-cleanup-test-");
    const server = await leader();
    const group = { pgid: server.pid, started: LONG_AGO, command: "node" };
    runDir(root, "aletha-verify-a", { pid: deadPid(), started: LONG_AGO }, [group]);
    expect(cleanup(root, false)).toEqual([
      "removed aletha-verify-a",
      "verify cleanup: stopped 0 process group(s), removed 1 temp dir(s)",
    ]);
    expect(running(server.pid)).toBe(true);
  });

  it("keeps the dirs and processes of a run whose owner still runs", async () => {
    const root = tempDir("aletha-cleanup-test-");
    const server = await leader();
    const group = { pgid: server.pid, started: startTime(server.pid), command: "node" };
    const owner = { pid: process.pid, started: startTime(process.pid) };
    const dir = runDir(root, "aletha-verify-a", owner, [group]);
    expect(cleanup(root, false)).toEqual([
      "verify cleanup: stopped 0 process group(s), removed 0 temp dir(s)",
    ]);
    expect([running(server.pid), existsSync(dir)]).toEqual([true, true]);
  });

  it("touches no dir without the marker or record, of another skill, or reached through a symlink", () => {
    const root = tempDir("aletha-cleanup-test-");
    const outside = tempDir("aletha-cleanup-outside-");
    const gone = { pid: deadPid(), started: LONG_AGO };
    const kept = [
      runDir(root, "aletha-verify-other-skill", gone, [], "/skills/verify-other"),
      runDir(outside, "aletha-verify-outside", gone),
      join(root, "aletha-verify-no-marker"),
      join(root, "aletha-verify-no-record"),
      runDir(root, "not-a-run", gone),
    ];
    mkdirSync(join(root, "aletha-verify-no-marker"));
    writeFileSync(join(root, "aletha-verify-no-marker/.aletha-verify-processes.json"), "{}");
    mkdirSync(join(root, "aletha-verify-no-record"));
    writeFileSync(join(root, "aletha-verify-no-record/.aletha-verify-pid"), String(gone.pid));
    symlinkSync(join(outside, "aletha-verify-outside"), join(root, "aletha-verify-link"));
    expect(cleanup(root, false)).toEqual([
      "verify cleanup: stopped 0 process group(s), removed 0 temp dir(s)",
    ]);
    expect(kept.filter((dir) => !existsSync(dir))).toEqual([]);
    expect(existsSync(join(root, "aletha-verify-link"))).toBe(true);
  });

  it("reports in the order of the folder names", () => {
    const root = tempDir("aletha-cleanup-test-");
    const gone = { pid: deadPid(), started: LONG_AGO };
    runDir(root, "aletha-verify-b", gone);
    runDir(root, "aletha-verify-a", gone);
    expect(cleanup(root, false)).toEqual([
      "removed aletha-verify-a",
      "removed aletha-verify-b",
      "verify cleanup: stopped 0 process group(s), removed 2 temp dir(s)",
    ]);
    expect(readdirSync(root)).toEqual([]);
  });

  it("trusts no folder or file another user owns or others may write", () => {
    const root = tempDir("aletha-cleanup-test-");
    const gone = { pid: deadPid(), started: LONG_AGO };
    const open = runDir(root, "aletha-verify-open-folder", gone);
    chmodSync(open, 0o777);
    const record = runDir(root, "aletha-verify-open-record", gone);
    chmodSync(join(record, ".aletha-verify-processes.json"), 0o666);
    const mine = runDir(root, "aletha-verify-mine", gone);
    const table = processTable() ?? new Map();
    const asOther = { tempRoot: root, skill: SKILL, table, dryRun: false, cli: CLI, env: {} };
    expect(cleanupLeftovers({ ...asOther, uid: (process.getuid?.() ?? 0) + 1 }).lines).toEqual([
      "verify cleanup: stopped 0 process group(s), removed 0 temp dir(s)",
    ]);
    expect(cleanup(root, false)).toEqual([
      "removed aletha-verify-mine",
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

describe("aletha verify cleanup after a run killed with SIGKILL", () => {
  it("lists, then stops the started server, which then holds nothing (its held connection closed by the kernel, its port free), and removes the run's dir", async () => {
    const parent = tempDir("aletha-cleanup-test-");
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
    const group = `process group ${String(pid)} (node) of aletha-verify-`;
    const lineStarting = (out: string, start: string) =>
      out.split("\n").some((line) => line.startsWith(start));
    const dryRun = verify(["--dry-run"]);
    expect(dryRun.code).toBe(0);
    expect(lineStarting(dryRun.out, `would stop ${group}`)).toBe(true);
    expect(dryRun.out).toMatch(/^would remove aletha-verify-\w+$/m);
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

/**
 * A stand-in for the Playwright executable: logs each call (its arguments and working directory)
 * as a JSON line to `log`, and answers `close` with `reply`, `%s` standing for the session.
 * Anything else it answers with nothing and exit 0. It never starts a browser.
 */
function fakePlaywright(reply: { out: string; code: number }): { exe: string; log: string } {
  const dir = tempDir("aletha-cleanup-pw-");
  const [exe, log] = [join(dir, "playwright"), join(dir, "calls.jsonl")];
  const script = [
    "#!/usr/bin/env node",
    'import { appendFileSync } from "node:fs";',
    "const args = process.argv.slice(2);",
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");`,
    'const session = args.find((arg) => arg.startsWith("-s="))?.slice(3) ?? "";',
    `if (args[2] === "close") process.stdout.write(${JSON.stringify(reply.out)}.replace("%s", session));`,
    `if (args[2] === "close") process.exitCode = ${String(reply.code)};`,
    "",
  ];
  writeFileSync(exe, script.join("\n"), { mode: 0o755 });
  return { exe, log };
}

/** Playwright 1.65.1's answer to closing an open session. */
const CLOSED = { out: "Browser '%s' closed\n", code: 0 };

/** Each `close` the fake Playwright got: the session and the folder it ran in. */
function closes(log: string): { session: string; cwd: string }[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { args: string[]; cwd: string })
    .filter(({ args }) => args[2] === "close")
    .map(({ args, cwd }) => ({ session: (args[1] ?? "").replace(/^-s=/, ""), cwd }));
}

/** A run dir as `runDir` writes it, whose record names `session`, used, as the runner writes it. */
function sessionRunDir(
  root: string,
  name: string,
  owner: { pid: number; started: string | null },
  session: { name: string; cwd: string },
): void {
  const dir = runDir(root, name, owner);
  const record = verifyProcessRecord(SKILL, owner, [], { drivers: ["web"], ...session });
  writeFileSync(join(dir, ".aletha-verify-processes.json"), record, { mode: 0o600 });
}

describe("cleanupLeftovers: the browser session a run recorded", () => {
  it("lists a gone run's session in a dry run, then closes it with aletha drive web close in the run's folder, and no session it has no record of", () => {
    const root = tempDir("aletha-cleanup-test-");
    const app = tempDir("aletha-cleanup-app-");
    const pw = fakePlaywright(CLOSED);
    const session = { name: "verify-under-test-counter-0a1b2c3d", cwd: app };
    sessionRunDir(root, "aletha-verify-a", { pid: deadPid(), started: LONG_AGO }, session);
    const live = { pid: process.pid, started: startTime(process.pid) };
    const running = { name: "verify-under-test-counter-0a1b2c3e", cwd: app };
    sessionRunDir(root, "aletha-verify-live", live, running);
    const env = { ...runEnvironment(process.env), ALETHA_PLAYWRIGHT: pw.exe };
    expect(cleanupReport(root, true, env)).toEqual({
      lines: [
        "would close session verify-under-test-counter-0a1b2c3d of aletha-verify-a",
        "would remove aletha-verify-a",
        "verify cleanup --dry-run: would stop 0 process group(s), would remove 1 temp dir(s)",
      ],
      ok: true,
    });
    expect(closes(pw.log)).toEqual([]);
    expect(cleanupReport(root, false, env)).toEqual({
      lines: [
        "closed session verify-under-test-counter-0a1b2c3d of aletha-verify-a",
        "removed aletha-verify-a",
        "verify cleanup: stopped 0 process group(s), removed 1 temp dir(s)",
      ],
      ok: true,
    });
    expect(closes(pw.log)).toEqual([{ session: session.name, cwd: app }]);
    expect(readdirSync(root)).toEqual(["aletha-verify-live"]);
  });

  it("never closes the session of a killed run while a later run of the same session name still runs", () => {
    const root = tempDir("aletha-cleanup-test-");
    const app = tempDir("aletha-cleanup-app-");
    const pw = fakePlaywright(CLOSED);
    const session = { name: "verify-under-test-counter-0a1b2c3d", cwd: app };
    sessionRunDir(root, "aletha-verify-a", { pid: deadPid(), started: LONG_AGO }, session);
    const live = { pid: process.pid, started: startTime(process.pid) };
    sessionRunDir(root, "aletha-verify-live", live, session);
    const env = { ...runEnvironment(process.env), ALETHA_PLAYWRIGHT: pw.exe };
    expect(cleanupReport(root, false, env)).toEqual({
      lines: [
        "removed aletha-verify-a",
        "verify cleanup: stopped 0 process group(s), removed 1 temp dir(s)",
      ],
      ok: true,
    });
    expect(closes(pw.log)).toEqual([]);
  });

  it("keeps the dir of a session it could not close, names the command that closes it, fails, and closes it on the next cleanup", () => {
    const root = tempDir("aletha-cleanup-test-");
    const app = tempDir("aletha-cleanup-app-");
    const broken = fakePlaywright({ out: "Error: the daemon did not answer\n", code: 1 });
    const session = { name: "verify-under-test-counter-0a1b2c3d", cwd: app };
    sessionRunDir(root, "aletha-verify-a", { pid: deadPid(), started: LONG_AGO }, session);
    const env = { ...runEnvironment(process.env), ALETHA_PLAYWRIGHT: broken.exe };
    const report = cleanupReport(root, false, env);
    expect(report.ok).toBe(false);
    expect(report.lines[0]).toMatch(
      /^could not close session verify-under-test-counter-0a1b2c3d of aletha-verify-a \(failed: drive web: .+\); kept aletha-verify-a for the next cleanup; or close it in .+: aletha drive web close --session verify-under-test-counter-0a1b2c3d$/,
    );
    expect(report.lines[0]).toContain(`close it in ${app}: `);
    expect(report.lines.slice(1)).toEqual([
      "verify cleanup: stopped 0 process group(s), removed 0 temp dir(s)",
    ]);
    expect(readdirSync(root)).toEqual(["aletha-verify-a"]);
    const working = fakePlaywright(CLOSED);
    const again = cleanupReport(root, false, { ...env, ALETHA_PLAYWRIGHT: working.exe });
    expect(again).toEqual({
      lines: [
        "closed session verify-under-test-counter-0a1b2c3d of aletha-verify-a",
        "removed aletha-verify-a",
        "verify cleanup: stopped 0 process group(s), removed 1 temp dir(s)",
      ],
      ok: true,
    });
  });
});

/** The driver that opens the app in the run's session, prints `driving` and never settles. */
const OPEN_AND_WAIT = [
  "export default async function drive(ctx, app) {",
  "  await ctx.aletha(['drive', 'web', 'open', app.url, '--session', ctx.session]);",
  "  console.log('driving');",
  "  await new Promise(() => {});",
  "}",
  "",
].join("\n");

/**
 * A copy of the fixture skill whose driver is `OPEN_AND_WAIT`, driven against the fixture app
 * with the fake Playwright and a scratch `TMPDIR`, ended by `signal` once it printed `driving`.
 * Resolves to the transcript, the session it names, the session its process record named just
 * before the signal, the scratch temp dir, the app's folder and a runner of `verify cleanup`.
 */
async function driveEndedBy(signal: NodeJS.Signals, pw: { exe: string }) {
  const parent = tempDir("aletha-cleanup-test-");
  cpSync(join(FIXTURES, "verify-ok"), join(parent, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "app"), join(parent, "app"), { recursive: true });
  writeFileSync(join(parent, "verify-ok/drivers/counter.mjs"), OPEN_AND_WAIT);
  const temp = join(parent, "tmp");
  mkdirSync(temp);
  const env = { ...process.env, TMPDIR: temp, ALETHA_PLAYWRIGHT: pw.exe };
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
  const driving = new Promise<void>((done) => {
    cli.stdout.setEncoding("utf8").on("data", (text: string) => {
      out += text;
      if (out.includes("| driving\n")) done();
    });
  });
  await Promise.race([closed, driving]);
  const recorded = recordedSessions(temp);
  cli.kill(signal);
  await closed;
  const session = /--session (verify-ok-counter-[0-9a-f]{8})$/m.exec(out)?.[1] ?? "";
  const cleanupCli = (args: string[]) => {
    const all = [BIN, "verify", "cleanup", ...target, ...args];
    const result = spawnSync(process.execPath, all, { cwd: parent, env, encoding: "utf8" });
    return { code: result.status, out: result.stdout + result.stderr };
  };
  return { out, session, recorded, temp, app: join(parent, "app"), cleanupCli };
}

/**
 * The sessions the run's records in `temp` name as used; notes their server's group for
 * `afterEach` in case the test fails before the cleanup stops it.
 */
function recordedSessions(temp: string): string[] {
  const sessions: string[] = [];
  for (const name of readdirSync(temp)) {
    const file = join(temp, name, ".aletha-verify-processes.json");
    if (!existsSync(file)) continue;
    const record = JSON.parse(readFileSync(file, "utf8")) as {
      groups: VerifyRecordedGroup[];
      session: { name: string; drivers: string[] } | null;
    };
    stranded.push(...record.groups.filter((g) => g.command === "node").map(({ pgid }) => pgid));
    if (record.session?.drivers.includes("web")) sessions.push(record.session.name);
  }
  return sessions;
}

describe("aletha verify cleanup: the browser session of a drive that was ended", () => {
  it("closes the session a drive killed with SIGKILL recorded, after listing it in a dry run", async () => {
    const pw = fakePlaywright(CLOSED);
    const run = await driveEndedBy("SIGKILL", pw);
    expect(run.out).toContain("| driving\n");
    expect(run.session).toMatch(/^verify-ok-counter-[0-9a-f]{8}$/);
    expect(run.recorded).toEqual([run.session]);
    expect(closes(pw.log)).toHaveLength(1);
    const dryRun = run.cleanupCli(["--dry-run"]);
    expect(dryRun.code).toBe(0);
    const dir = "aletha-verify-\\w+";
    expect(dryRun.out).toMatch(new RegExp(`^would close session ${run.session} of ${dir}$`, "m"));
    expect(closes(pw.log)).toHaveLength(1);
    const done = run.cleanupCli([]);
    expect(done.code).toBe(0);
    expect(done.out).toMatch(new RegExp(`^closed session ${run.session} of ${dir}$`, "m"));
    expect(closes(pw.log).slice(1)).toEqual([{ session: run.session, cwd: run.app }]);
    expect(readdirSync(run.temp)).toEqual([]);
  });

  it("lets a drive ended by SIGTERM close its own session and leave no record of it", async () => {
    const pw = fakePlaywright(CLOSED);
    const run = await driveEndedBy("SIGTERM", pw);
    expect(run.out).toContain("| driving\n");
    expect(closes(pw.log).slice(1)).toEqual([{ session: run.session, cwd: run.app }]);
    expect(readdirSync(run.temp).filter((name) => name.startsWith("aletha-verify-"))).toEqual([]);
    expect(run.cleanupCli([])).toEqual({
      code: 0,
      out: "verify cleanup: stopped 0 process group(s), removed 0 temp dir(s)\n",
    });
  });
});
