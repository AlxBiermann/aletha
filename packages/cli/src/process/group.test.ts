import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessGroups, runShell, superviseGroup } from "./index.ts";

const ENTRY = pathToFileURL(join(import.meta.dirname, "index.ts")).href;

/** PIDs a test saw; whatever a failed test leaves running is killed after it. */
const seen: number[] = [];
afterEach(() => {
  for (const pid of seen.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // gone, as it should be
    }
  }
});

/** Whether process `pid` still runs: `ps` lists it, and not as a zombie. Never by name. */
function running(pid: number): boolean {
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout;
  return state.trim() !== "" && !state.trim().startsWith("Z");
}

/** The first line `stream` prints, as numbers; each is remembered for the cleanup. */
function pidsFrom(stream: NodeJS.ReadableStream): Promise<number[]> {
  return new Promise((resolve) => {
    let text = "";
    stream.setEncoding("utf8");
    const onData = (chunk: string): void => {
      text += chunk;
      if (!text.includes("\n")) return;
      stream.removeListener("data", onData);
      const pids = (text.split("\n")[0] ?? "").split(" ").map(Number);
      seen.push(...pids);
      resolve(pids);
    };
    stream.on("data", onData);
  });
}

/** Resolves once `stream` ended: every process holding its write end has exited. */
function closed(stream: NodeJS.ReadableStream): Promise<void> {
  return new Promise((resolve) => {
    stream.on("end", resolve);
    stream.resume();
  });
}

/**
 * Starts a parent Node process that runs `body` with the module's exports in scope: the test's
 * stand-in for `gate run`, `correct propose` or `verify`. Its stderr is inherited by the group it
 * starts, so the stderr's end means the parent and the whole group are gone.
 */
function parent(body: string): { child: ChildProcess; exited: Promise<NodeJS.Signals | null> } {
  const driver = [
    'import { writeSync } from "node:fs";',
    "const { ProcessGroups, forwardSignals, superviseGroup } = await import(process.argv[1]);",
    "const budget = new AbortController().signal;",
    body,
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", driver, ENTRY], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<NodeJS.Signals | null>((resolve) => {
    child.on("exit", (_code, signal) => {
      resolve(signal);
    });
  });
  return { child, exited };
}

describe("superviseGroup", () => {
  it("kills what the leader left running in its group when the leader exits", async () => {
    const groups = new ProcessGroups();
    const budget = new AbortController();
    const group = superviseGroup(
      "/bin/sh",
      ["-c", "sleep 300 & echo $!"],
      { stdio: ["ignore", "pipe", "pipe"] },
      { groups, budget: budget.signal },
    );
    const [grandchild = 0] = await pidsFrom(group.child.stdout as NodeJS.ReadableStream);
    // The grandchild holds the pipes: the group ends only once it is gone.
    const end = await group.ended;
    expect(end).toEqual({ code: 0, signal: null, error: null });
    expect(running(grandchild)).toBe(false);
    expect(groups.groups.size).toBe(0);
  });

  it("kills the whole group at the budget, also members that ignore SIGTERM", async () => {
    const groups = new ProcessGroups();
    const budget = new AbortController();
    const group = superviseGroup(
      "/bin/sh",
      ["-c", "trap '' TERM; sleep 300 & echo $!; wait"],
      { stdio: ["ignore", "pipe", "pipe"] },
      { groups, budget: budget.signal },
    );
    const [grandchild = 0] = await pidsFrom(group.child.stdout as NodeJS.ReadableStream);
    budget.abort();
    const end = await group.ended;
    expect(end).toEqual({ code: null, signal: "SIGKILL", error: null });
    expect(running(grandchild)).toBe(false);
    expect(running(group.child.pid ?? 0)).toBe(false);
  });
});

describe("runShell", () => {
  // Shows the loss on Linux, where CI runs it: without the wait for the pipes nearly every output
  // is lost there, while on macOS the case passes then too.
  it("keeps the output of commands that run side by side: one's exit makes libuv report the others' before their output was read", async () => {
    const { signal } = new AbortController();
    const shell = (command: string) => {
      const options = { cwd: "/", env: process.env, maxChars: 1000 };
      return runShell(command, options, { groups: new ProcessGroups(), budget: signal });
    };
    const lanes = Array.from({ length: 8 }, async (_, lane) => {
      const lost: string[] = [];
      for (let round = 0; round < 25; round += 1) {
        const line = `${String(lane)}-${String(round)}\n`;
        const { output, code } = await shell(`echo ${line}exit 3`);
        if (output !== line || code !== 3) lost.push(`${line.trim()}: ${output}`);
      }
      return lost;
    });
    expect((await Promise.all(lanes)).flat()).toEqual([]);
  });

  it("does not wait for the end of a process that left the group and still holds the pipes", async () => {
    const script =
      "const { spawn } = require('node:child_process'); const child = spawn('sleep', ['300'], { detached: true, stdio: 'inherit' }); console.log(child.pid); child.unref();";
    const options = {
      cwd: "/",
      env: { ...process.env, NODE: process.execPath, SCRIPT: script },
      maxChars: 1000,
    };
    const { signal } = new AbortController();
    const scope = { groups: new ProcessGroups(), budget: signal };
    const run = await runShell('"$NODE" -e "$SCRIPT"', options, scope);
    const escaped = Number(run.output);
    seen.push(escaped);
    expect(run).toMatchObject({ code: 0, timedOut: false });
    expect(running(escaped)).toBe(true);
  });
});

describe("runShell: a process that left the group", () => {
  it("cannot turn a finished command into an overflow with what it prints after the exit", async () => {
    const script =
      "const { spawn } = require('node:child_process'); const child = spawn('sh', ['-c', 'while kill -0 $LEADER 2> /dev/null; do sleep 0.01; done; seq 1 2000; exec sleep 300'], { detached: true, stdio: 'inherit' }); console.log(child.pid); child.unref();";
    const env = { ...process.env, NODE: process.execPath, SCRIPT: script };
    const options = { cwd: "/", env, maxChars: 1000 };
    const scope = { groups: new ProcessGroups(), budget: new AbortController().signal };
    const run = await runShell('export LEADER=$$; "$NODE" -e "$SCRIPT"; exit 0', options, scope);
    seen.push(Number.parseInt(run.output, 10));
    expect(run).toMatchObject({ code: 0, overflow: false });
    expect(run.output).toMatch(/^[1-9]\d*\n/);
  });
});

describe("forwardSignals", () => {
  it("a SIGTERM to the parent kills its whole group, members that ignore SIGTERM included, and ends the parent by SIGTERM", async () => {
    const { child, exited } = parent(
      [
        "const groups = new ProcessGroups();",
        "forwardSignals(() => groups.killAll());",
        "const script = \"trap '' TERM; sleep 300 & echo $!; exec sleep 300\";",
        'const options = { stdio: ["ignore", "pipe", "inherit"] };',
        'const group = superviseGroup("/bin/sh", ["-c", script], options, { groups, budget });',
        'group.child.stdout.on("data", (chunk) => writeSync(1, `${group.child.pid} ${chunk}`));',
      ].join("\n"),
    );
    const ended = closed(child.stderr as NodeJS.ReadableStream);
    const [leader = 0, grandchild = 0] = await pidsFrom(child.stdout as NodeJS.ReadableStream);
    child.kill("SIGTERM");
    expect(await exited).toBe("SIGTERM");
    await ended;
    expect([running(leader), running(grandchild)]).toEqual([false, false]);
  });

  it("a SIGTERM raised the moment a group is spawned still kills it and ends the parent by SIGTERM", async () => {
    // The signal arrives between the spawn and anything else the parent does: the group is
    // registered in that same step, and the handler, installed before, runs from the event loop.
    const { child, exited } = parent(
      [
        "const groups = new ProcessGroups((pid) => {",
        "  writeSync(1, `${pid}\\n`);",
        '  process.kill(process.pid, "SIGTERM");',
        "});",
        "forwardSignals(() => groups.killAll());",
        'const options = { stdio: ["ignore", "ignore", "inherit"] };',
        'superviseGroup("/bin/sh", ["-c", "trap \'\' TERM; exec sleep 300"], options, { groups, budget });',
      ].join("\n"),
    );
    const ended = closed(child.stderr as NodeJS.ReadableStream);
    const [leader = 0] = await pidsFrom(child.stdout as NodeJS.ReadableStream);
    expect(await exited).toBe("SIGTERM");
    await ended;
    expect(running(leader)).toBe(false);
  });
});
