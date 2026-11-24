import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { VerifyCall } from "@trellis/core";
import { afterEach, describe, expect, it } from "vitest";
import { answerCall } from "./calls.ts";
import { RunOutput } from "./output.ts";
import { RunResources } from "./process.ts";
import type { Clock } from "./process.ts";
import { RunDirs } from "./run-dirs.ts";
import type { CallScope, RunState } from "./scope.ts";
import { startCall, stopCall } from "./start.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const FIXTURES = join(REPO_ROOT, "fixtures/verify-skill");
/** The stand-in server; its modes are described in the file. */
const PROCESS = join(FIXTURES, "processes/app-process.mjs");
const READY = { source: String.raw`^listening on (http:\/\/127\.0\.0\.1:(\d+)\/)$`, flags: "" };

type StartCall = Extract<VerifyCall, { kind: "start" }>;

/** What `ctx.start` resolves with in the runner's reply. */
interface Started {
  id: number;
  match: string[];
  output: string;
}

/** The clock of a test: every wait the runner asks for is a signal only the test aborts. */
class TestClock implements Clock {
  readonly waits: { ms: number; controller: AbortController }[] = [];
  readonly #asked: (() => void)[] = [];

  after(ms: number): AbortSignal {
    const controller = new AbortController();
    this.waits.push({ ms, controller });
    for (const notify of this.#asked.splice(0)) notify();
    return controller.signal;
  }

  /** The runner's wait number `n` (from 0), once it asked for it. */
  async wait(n: number): Promise<{ ms: number; controller: AbortController }> {
    for (;;) {
      const wait = this.waits[n];
      if (wait !== undefined) return wait;
      await new Promise<void>((asked) => this.#asked.push(asked));
    }
  }
}

/** One runner's call scope with a test clock, a budget the test aborts and the printed report. */
interface Harness {
  readonly scope: CallScope;
  readonly resources: RunResources;
  readonly clock: TestClock;
  readonly budget: AbortController;
  readonly printed: string[];
}

const harnesses: Harness[] = [];
/** Processes a test started outside any group the runner knows; the test stops them itself. */
const strays: number[] = [];
const temps: string[] = [];
const servers: Server[] = [];

afterEach(() => {
  for (const { resources } of harnesses.splice(0)) {
    resources.killAll();
    resources.removeTempDirs();
  }
  for (const pid of strays.splice(0)) {
    if (running(pid)) process.kill(pid, "SIGKILL");
  }
  for (const server of servers.splice(0)) server.close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function harness(): Harness {
  const clock = new TestClock();
  const budget = new AbortController();
  const printed: string[] = [];
  const resources = new RunResources((pid, command) => {
    dirs.addGroup(pid, command);
  });
  const dirs = new RunDirs("/skill/under/test", resources);
  const state: RunState = {
    steps: ["doctor", "launch", "counter", "stop"],
    resolved: [],
    failures: [],
    current: "launch",
    done: false,
    url: null,
    usedDriveWeb: false,
  };
  const output = new RunOutput(
    (text) => printed.push(text),
    () => null,
  );
  const scope: CallScope = {
    cli: { node: process.execPath, script: BIN },
    root: REPO_ROOT,
    env: process.env,
    state,
    resources,
    budget: budget.signal,
    output,
    dirs,
    clock,
  };
  const made = { scope, resources, clock, budget, printed };
  harnesses.push(made);
  return made;
}

/** A `ctx.start` call of the stand-in server in `mode`. */
function call(args: string[], extra: Partial<StartCall> = {}): StartCall {
  return { kind: "start", command: "node", args: [PROCESS, ...args], ready: READY, ...extra };
}

/** Whether `pid` is a running process: listed by `ps` and no zombie. */
function running(pid: number): boolean {
  const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  const state = stat.stdout.trim();
  // Z: a zombie; E (macOS) and X (Linux): exiting or dead, its sockets already closed.
  return state !== "" && !/^[ZEX]/.test(state);
}

/** Whether nothing listens on `port` of 127.0.0.1: this test can listen there itself. */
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

/** The number a line `<prefix> <n>` of `text` names. */
function numberAfter(text: string, prefix: string): number {
  const match = new RegExp(`^(?:\\| )?${prefix} (\\d+)`, "m").exec(text);
  if (match?.[1] === undefined) throw new Error(`no line "${prefix} <n>" in:\n${text}`);
  return Number(match[1]);
}

/** A server the stand-in reports to: its port, and the first text it receives. */
async function reportServer(): Promise<{ port: string; reported: Promise<string> }> {
  const server = createServer();
  servers.push(server);
  const reported = new Promise<string>((done) => {
    server.on("connection", (socket) => socket.setEncoding("utf8").on("data", done));
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? String(address.port) : "";
  return { port, reported };
}

/** Starts the stand-in in `mode` until ready; its reply, PID and port. */
async function started(h: Harness, args: string[]) {
  const reply = await startCall(h.scope, "launch", call(args));
  if (!reply.ok) throw new Error(`not started: ${String(reply.message)}`);
  const value = reply.value as Started;
  return { ...value, pid: numberAfter(value.output, "pid"), port: Number(value.match[2]) };
}

describe("ctx.start: waits for the ready line and stops the whole group", () => {
  it("resolves on the ready line, its group registered and recorded before the call returns", async () => {
    const h = harness();
    const replying = startCall(h.scope, "launch", call(["serve"]));
    const [pid] = [...h.resources.groups];
    if (pid === undefined) throw new Error("no group registered");
    const [dir = ""] = h.resources.tempDirs;
    const record = JSON.parse(
      readFileSync(join(dir, ".trellis-verify-processes.json"), "utf8"),
    ) as {
      groups: { pgid: number; started: string | null; command: string }[];
    };
    expect(record).toMatchObject({
      schema: 1,
      skill: "/skill/under/test",
      owner: { pid: process.pid },
      groups: [{ pgid: pid, command: "node" }],
    });
    expect(record.groups[0]?.started).toMatch(/ \d{4}$/);
    expect(readFileSync(join(dir, ".trellis-verify-pid"), "utf8")).toBe(String(process.pid));

    const reply = await replying;
    const value = reply.value as Started;
    const port = Number(value.match[2]);
    expect(value.match[1]).toBe(`http://127.0.0.1:${String(port)}/`);
    const url = `http://127.0.0.1:${String(port)}/`;
    expect(value.output).toBe(`pid ${String(pid)}\nport ${String(port)}\nlistening on ${url}`);
    expect(await stopCall(h.scope, "launch", value.id)).toEqual({ ok: true, value: null });
    expect(running(pid)).toBe(false);
    expect(await portFree(port)).toBe(true);
    expect(h.printed.join("")).toBe(
      [
        "## start node",
        `$ node ${PROCESS} serve`,
        `| pid ${String(pid)}`,
        `| port ${String(port)}`,
        `| listening on ${url}`,
        "ready",
        "## stop node",
        `$ node ${PROCESS} serve`,
        "killed by SIGTERM",
        "",
      ].join("\n"),
    );
    expect(h.clock.waits.map(({ ms }) => ms)).toEqual([60_000, 5_000]);
    expect(h.scope.state.failures).toEqual([]);
  });

  it("fails a process that exits before it is ready, naming the exit code, with its last 20 lines", async () => {
    const h = harness();
    const reply = await startCall(h.scope, "launch", call(["exit", "3"]));
    expect(reply).toEqual({ ok: false, message: "node exited 3 before it was ready" });
    expect(h.scope.state.failures).toEqual([
      { step: "launch", message: "node exited 3 before it was ready" },
    ]);
    const tail = Array.from({ length: 20 }, (_, index) => `| line ${String(index + 6)}\n`);
    expect(h.printed.join("")).toBe(
      `## start node\n$ node ${PROCESS} exit 3\n${tail.join("")}exit 3\n`,
    );
  });

  it("fails a process not ready within its timeout on the run's clock and stops it", async () => {
    const h = harness();
    const replying = startCall(h.scope, "launch", call(["never"], { timeout: 7 }));
    const [pid = 0] = [...h.resources.groups];
    const timeout = await h.clock.wait(0);
    expect(timeout.ms).toBe(7_000);
    timeout.controller.abort();
    expect(await replying).toEqual({ ok: false, message: "node not ready after 7 s" });
    expect(h.scope.state.failures).toEqual([
      { step: "launch", message: "node not ready after 7 s" },
    ]);
    expect(running(pid)).toBe(false);
    expect(h.printed.join("")).toMatch(/\nnode not ready after 7 s; killed by SIGTERM\n$/);
  });

  it("sends SIGKILL to a process that ignores SIGTERM once the grace is over", async () => {
    const h = harness();
    const report = await reportServer();
    const app = await started(h, ["serve", "--ignore-term", report.port]);

    const stopping = stopCall(h.scope, "launch", app.id);
    expect(await report.reported).toBe("SIGTERM ignored\n");
    const grace = await h.clock.wait(1);
    expect(grace.ms).toBe(5_000);
    expect(running(app.pid)).toBe(true);
    grace.controller.abort();
    expect(await stopping).toEqual({ ok: true, value: null });
    expect(running(app.pid)).toBe(false);
    expect(await portFree(app.port)).toBe(true);
    expect(h.printed.join("")).toMatch(
      /## stop node\n\$ node \S+ serve --ignore-term \d+\n\| SIGTERM ignored\nkilled by SIGKILL: still running 5 s after SIGTERM\n$/,
    );
  });

  it("stops a grandchild in the same process group with it: the leader is gone, the grandchild holds nothing any more", async () => {
    const h = harness();
    const hold = await holdListener();
    const app = await started(h, ["group", "--child-hold", String(hold.port)]);
    const child = numberAfter(app.output, "child");
    const childPort = Number(/^child \d+ (\d+)$/m.exec(app.output)?.[1]);
    expect(running(child)).toBe(true);
    const stopping = stopCall(h.scope, "launch", app.id);
    await hold.closed;
    // Both died at SIGTERM; a stop that still sees the dying grandchild waits for its grace.
    (await h.clock.wait(1)).controller.abort();
    expect(await stopping).toEqual({ ok: true, value: null });
    expect(noSuchProcess(app.pid)).toBe(true);
    expect([await portFree(app.port), await portFree(childPort)]).toEqual([true, true]);
    expect(h.printed.join("")).toMatch(
      /\n\$ node \S+ group --child-hold \d+\nkilled by SIGTERM\n$/,
    );
  });

  it.each([
    { holds: "holds the runner's stderr", extra: [] },
    { holds: "holds no pipe of the runner", extra: ["--quiet"] },
  ])(
    "gives a member that ignores SIGTERM the grace, then kills it so it holds nothing any more, when it $holds",
    async ({ extra }) => {
      const h = harness();
      const report = await reportServer();
      const leaderHold = await holdListener();
      const childHold = await holdListener();
      const app = await started(h, [
        "group",
        "--hold",
        String(leaderHold.port),
        "--child-ignores-term",
        report.port,
        "--child-hold",
        String(childHold.port),
        ...extra,
      ]);
      const child = numberAfter(app.output, "child");
      const childPort = Number(/^child \d+ (\d+)$/m.exec(app.output)?.[1]);
      const stopping = stopCall(h.scope, "launch", app.id);
      expect(await report.reported).toBe("SIGTERM ignored\n");
      await leaderHold.closed;
      const grace = await h.clock.wait(1);
      expect(running(child)).toBe(true);
      grace.controller.abort();
      expect(await stopping).toEqual({ ok: true, value: null });
      await childHold.closed;
      expect(noSuchProcess(app.pid)).toBe(true);
      expect(await portFree(childPort)).toBe(true);
      expect(h.printed.join("")).toMatch(
        /\nkilled by SIGTERM; the rest of its process group was still running 5 s after SIGTERM and was killed\n$/,
      );
    },
  );

  it("cannot reach a process that left the group for a session of its own, says so, and still ends", async () => {
    const h = harness();
    const leaderHold = await holdListener();
    const app = await started(h, ["group", "--detached", "--hold", String(leaderHold.port)]);
    const child = numberAfter(app.output, "child");
    strays.push(child);
    const stopping = stopCall(h.scope, "launch", app.id);
    // The child holds the inherited stderr, so the group never ends by itself: once the leader died
    // at SIGTERM the grace (wait 1) runs out with nothing of the group left to kill, and the pipes
    // get one more grace (wait 2).
    await leaderHold.closed;
    (await h.clock.wait(1)).controller.abort();
    const pipes = await h.clock.wait(2);
    expect(pipes.ms).toBe(5_000);
    pipes.controller.abort();
    expect(await stopping).toEqual({ ok: true, value: null });
    expect(noSuchProcess(app.pid)).toBe(true);
    expect(running(child)).toBe(true);
    expect(h.printed.join("")).toMatch(
      /\nkilled by SIGTERM; a process that left its process group still holds its output and runs on: trellis cannot stop it\n$/,
    );
  });

  it("stops once however often stop() is called", async () => {
    const h = harness();
    const app = await started(h, ["serve"]);
    const replies = await Promise.all([
      stopCall(h.scope, "launch", app.id),
      stopCall(h.scope, "launch", app.id),
      h.resources.stopAll(),
    ]);
    expect(replies.slice(0, 2)).toEqual([
      { ok: true, value: null },
      { ok: true, value: null },
    ]);
    expect(h.printed.join("").match(/^## stop node$/gm)).toHaveLength(1);
    expect(running(app.pid)).toBe(false);
  });

  it("kills a process still waiting when the run's budget runs out, leaving the failure to the verdict", async () => {
    const h = harness();
    const replying = startCall(h.scope, "launch", call(["never"]));
    const [pid = 0] = [...h.resources.groups];
    h.budget.abort();
    expect(await replying).toEqual({ ok: false, message: "stopped: the run's time ran out" });
    expect(h.scope.state.failures).toEqual([]);
    expect(running(pid)).toBe(false);
    expect(h.printed.join("")).toMatch(/\nstopped: the run's time ran out; killed by SIGKILL\n$/);
  });

  it("stops a process still waiting when the run ends, without a failure of its own", async () => {
    const h = harness();
    const replying = startCall(h.scope, "launch", call(["never"]));
    const [pid = 0] = [...h.resources.groups];
    await h.resources.stopAll();
    expect(await replying).toEqual({
      ok: false,
      message: "stopped before it was ready: the run ended",
    });
    expect(h.scope.state.failures).toEqual([]);
    expect(running(pid)).toBe(false);
  });

  it("refuses a ready that is no RegExp or does not compile, a cwd outside the root or missing, a missing command and an unknown stop", async () => {
    const h = harness();
    const start = { kind: "start", command: "node", args: [] };
    const notRegExp = await answerCall(h.scope, { ...start, ready: "listening" });
    const broken = await answerCall(h.scope, { ...start, ready: { source: "(", flags: "" } });
    const outside = await startCall(h.scope, "launch", call([], { cwd: ".." }));
    const absolute = await startCall(h.scope, "launch", call([], { cwd: "/" }));
    const noFolder = await startCall(h.scope, "launch", call([], { cwd: "no-such-folder" }));
    const missing = await startCall(
      h.scope,
      "launch",
      call([], { command: "trellis-no-such-cmd" }),
    );
    const unknown = await stopCall(h.scope, "launch", 9);
    expect(
      [notRegExp, outside, absolute, noFolder, missing, unknown].map(({ message }) => message),
    ).toEqual([
      "ctx.start: ready: must be a RegExp, matched against each line of the output",
      "ctx.start: cwd: .. is outside the app's root",
      "ctx.start: cwd: / is outside the app's root",
      "ctx.start: cwd: no-such-folder is no folder in the app's root",
      "trellis-no-such-cmd could not be started: spawn trellis-no-such-cmd ENOENT",
      "stop() of ctx.start: no process was started as 9",
    ]);
    expect(broken.message).toMatch(/^ctx\.start: ready: Invalid regular expression/);
    expect(h.scope.state.failures).toHaveLength(7);
    expect(h.resources.groups.size).toBe(0);
  });
});

/**
 * A drive's parts in a temp folder: the fixture skill with `driver`, its app (the stand-in server,
 * holding a connection to `holdPort` when given), and a TMPDIR.
 */
function driveSetup(driver: string, holdPort?: number) {
  const parent = mkdtempSync(join(tmpdir(), "trellis-start-test-"));
  temps.push(parent);
  cpSync(join(FIXTURES, "verify-ok"), join(parent, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "app"), join(parent, "app"), { recursive: true });
  const hold = holdPort === undefined ? [] : ["--hold", String(holdPort)];
  const args = JSON.stringify([PROCESS, "serve", ...hold]);
  const app = [
    "export function doctor() {}",
    "export async function launch(ctx) {",
    `  const app = await ctx.start("node", ${args}, {`,
    String.raw`    ready: /^listening on (http:\/\/127\.0\.0\.1:\d+\/)$/,`,
    "  });",
    "  return { url: app.match[1], stop: app.stop };",
    "}",
    "",
  ].join("\n");
  writeFileSync(join(parent, "verify-ok/app.mjs"), app);
  writeFileSync(
    join(parent, "verify-ok/drivers/counter.mjs"),
    `export default async function drive(ctx) {\n${driver}\n}\n`,
  );
  const temp = join(parent, "tmp");
  mkdirSync(temp);
  return { parent, temp };
}

const DRIVE = ["verify", "drive", "counter", "--skill", "verify-ok", "--root", "app"];

/** Whether no process `pid` exists any more, not even as a zombie (`kill(pid, 0)` is `ESRCH`). */
function noSuchProcess(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}

/**
 * A listener the stand-in connects to with `--hold`: `closed` resolves when the kernel closed the
 * stand-in's side, which happens exactly when its process is torn down.
 */
async function holdListener(): Promise<{ port: number; closed: Promise<void> }> {
  const server = createServer();
  servers.push(server);
  const closed = new Promise<void>((done) => {
    server.once("connection", (socket) => {
      socket.on("error", () => undefined);
      socket.once("close", () => {
        done();
      });
      socket.resume();
    });
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { port, closed };
}

describe("every way a drive ends stops what ctx.start started", () => {
  it.each([
    { end: "a pass", driver: "", extra: [], verdict: "verify drive counter: ok" },
    {
      end: "a failed expectation",
      driver: "  ctx.fail('the counter is wrong');",
      extra: [],
      verdict: "✖ counter: the counter is wrong",
    },
    {
      end: "a throwing driver",
      driver: "  throw new Error('boom');",
      extra: [],
      verdict: "✖ counter: boom (drivers/counter.mjs:2)",
    },
    {
      end: "a driver calling process.exit",
      driver: "  process.exit(0);",
      extra: [],
      verdict: "✖ counter: the skill's process ended (exit 0) before counter finished",
    },
    {
      end: "the run's timeout",
      driver: "  await new Promise(() => {});",
      extra: ["--timeout", "3"],
      verdict: "✖ timeout: no verdict after 3 s",
    },
  ])("$end", async ({ driver, extra, verdict }) => {
    const { parent, temp } = driveSetup(driver);
    const result = spawnSync(process.execPath, [BIN, ...DRIVE, ...extra], {
      cwd: parent,
      encoding: "utf8",
      env: { ...process.env, TMPDIR: temp },
    });
    const out = result.stdout + result.stderr;
    expect(out).toContain(verdict);
    expect(out.indexOf("## stop node\n")).toBeGreaterThan(-1);
    expect(out.indexOf("## stop node\n")).toBeLessThan(out.lastIndexOf("verify drive counter:"));
    expect(noSuchProcess(numberAfter(out, "pid"))).toBe(true);
    expect(await portFree(numberAfter(out, "port"))).toBe(true);
    expect(readdirSync(temp)).toEqual([]);
  });

  it.each(["SIGINT", "SIGTERM"] as const)(
    "%s to the CLI: the started server holds nothing any more, its held connection closed by the kernel and its port free",
    async (signal) => {
      const hold = await holdListener();
      const { parent, temp } = driveSetup(
        "  console.log('driving');\n  await new Promise(() => {});",
        hold.port,
      );
      const cli = spawn(process.execPath, [BIN, ...DRIVE], {
        cwd: parent,
        env: { ...process.env, TMPDIR: temp },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      const closed = new Promise<NodeJS.Signals | null>((done) => {
        cli.on("close", (_code, ended) => {
          done(ended);
        });
      });
      const driving = new Promise<void>((done) => {
        cli.stdout.setEncoding("utf8").on("data", (text: string) => {
          out += text;
          if (out.includes("| driving\n")) done();
        });
      });
      await Promise.race([driving, closed]);
      cli.kill(signal);
      expect(await closed).toBe(signal);
      expect(out).toContain("| driving\n");
      await hold.closed;
      expect(await portFree(numberAfter(out, "port"))).toBe(true);
      expect(readdirSync(temp)).toEqual([]);
    },
  );
});
