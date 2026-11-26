import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parseMediaState } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  FAKE_COUNTERS,
  actions,
  calls,
  cleanTemps,
  closeEndpoints,
  drive,
  driveAsync,
  expectOneLine,
  fakeEndpoint,
  out,
  workspace,
} from "./drive-web-harness.ts";
import type { Workspace } from "./drive-web-harness.ts";

afterEach(cleanTemps);
afterEach(closeEndpoints);

const STATE = "media-state.json";
const DIR = ".aletha/.cache/drive/aletha";
/** The one function `perf stop` sends. */
const STOP = "async page => { await page.context().browser().stopTracing(); }";
/** The function `perf start` sends for the trace file `file`. */
const start = (file: string) =>
  `async page => { await page.context().browser().startTracing(page, { path: ${JSON.stringify(file)} }); }`;
/** The one function `metrics` sends, whatever its budgets are. */
const READ =
  "async page => { const session = await page.context().newCDPSession(page); try { await session.send('HeapProfiler.collectGarbage'); await session.send('Performance.enable'); const { metrics } = await session.send('Performance.getMetrics'); return metrics; } finally { await session.detach(); } }";
/** What `metrics` prints for `FAKE_COUNTERS`. */
const LINES =
  "Documents 1\nFrames 1\nJSEventListeners 16\nLayoutObjects 24\nNodes 41\nResources 0\nJSHeapUsedSize 1491384\nJSHeapTotalSize 2179072\n";
const BUDGETED =
  "Documents, Frames, JSEventListeners, LayoutObjects, Nodes, Resources, JSHeapUsedSize";
const NOT_OPEN =
  'drive web: session "aletha" is not open; run `aletha drive web open <url> --session aletha` or `aletha drive web attach <endpoint> --session aletha`';

/** Runs each step in order and expects exit 0 from all of them; returns their outputs. */
function steps(ws: Workspace, list: readonly (readonly string[])[]): string[] {
  return list.map((args) => {
    const result = drive(ws, args);
    expect(result.code, `${args.join(" ")}: ${result.out}`).toBe(0);
    return result.out;
  });
}

/** The session's media state as the state file holds it. */
const stateOf = (ws: Workspace) =>
  parseMediaState(JSON.parse(readFileSync(join(out(ws), STATE), "utf8")));

/** The fake Playwright's answer to the counter read: `counters` as the JSON list, then `after`. */
const answers = (counters: unknown, after = "") => ({
  replies: { "run-code": { out: `${JSON.stringify(counters)}\n${after}`, code: 0 } },
});

/** Each code Playwright's `run-code` was handed, in order. */
const codes = (ws: Workspace) =>
  calls(ws)
    .filter((call) => call.args[2] === "run-code")
    .map((call) => call.args[3]);

describe("drive web perf", () => {
  it("start and stop print the trace's path, keep its name in the state meanwhile and hand Playwright two fixed functions", () => {
    const ws = workspace();
    const file = join(out(ws), "perf-1.json");
    expect(drive(ws, ["perf", "start"])).toEqual({
      code: 0,
      out: `recording: perf ${DIR}/perf-1.json\n`,
    });
    expect(stateOf(ws)).toEqual({ perf: { name: "perf-1" } });
    expect(existsSync(file)).toBe(false);
    expect(drive(ws, ["perf", "stop"])).toEqual({
      code: 0,
      out: `artifact: perf ${DIR}/perf-1.json\n`,
    });
    expect(existsSync(file)).toBe(true);
    expect(existsSync(join(out(ws), STATE))).toBe(false);
    expect(isAbsolute(file)).toBe(true);
    expect(calls(ws).map((call) => call.args)).toEqual([
      ["cli", "-s=aletha", "run-code", start(file), "--raw"],
      ["cli", "-s=aletha", "run-code", STOP, "--raw"],
    ]);
  });

  it("start counts the default name up and takes --name; an older file of the name goes first", () => {
    const ws = workspace();
    const printed = steps(ws, [
      ["perf", "start"],
      ["perf", "stop"],
      ["perf", "start"],
      ["perf", "stop"],
    ]);
    expect(printed[2]).toBe(`recording: perf ${DIR}/perf-2.json\n`);
    const load = join(out(ws), "load.json");
    writeFileSync(load, "an older trace");
    expect(drive(ws, ["perf", "start", "--name", "load"]).out).toBe(
      `recording: perf ${DIR}/load.json\n`,
    );
    expect(existsSync(load)).toBe(false);
    expect(drive(ws, ["perf", "stop"]).out).toBe(`artifact: perf ${DIR}/load.json\n`);
    expect(readFileSync(load, "utf8")).toBe("");
    expect(codes(ws).at(-2)).toBe(start(load));
  });

  it("stop without a start is refused naming perf start, without calling Playwright", () => {
    const ws = workspace();
    const result = drive(ws, ["perf", "stop"]);
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: no perf is recording in session "aletha"; run `aletha drive web perf start --session aletha` first',
    );
    expect(existsSync(ws.log)).toBe(false);
  });

  it("a second start is refused naming perf stop, without calling Playwright: the running trace keeps its file", () => {
    const ws = workspace();
    steps(ws, [["perf", "start", "--session", "s"]]);
    const result = drive(ws, ["perf", "start", "--session", "s", "--name", "other"]);
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: perf "perf-1" is already recording in session "s"; run `aletha drive web perf stop --session s` first',
    );
    expect(calls(ws)).toHaveLength(1);
    expect(drive(ws, ["perf", "stop", "--session", "s"]).code).toBe(0);
    expect(existsSync(join(out(ws, "s"), "perf-1.json"))).toBe(true);
    expect(existsSync(join(out(ws, "s"), "other.json"))).toBe(false);
  });

  it("start refuses a --name that is no drive name or the state file's own, before Playwright runs", () => {
    const ws = workspace();
    steps(ws, [["video", "start"]]);
    const names = ["../x", "/tmp/x", "a/b", "A", "x.json", "--config=x", ""];
    for (const name of names) {
      const result = drive(ws, ["perf", "start", `--name=${name}`]);
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: --name "${name}" does not match ^[a-z0-9][a-z0-9-]{0,62}$`,
      );
    }
    const state = drive(ws, ["perf", "start", "--name", "media-state"]);
    expect(state.code).toBe(1);
    expectOneLine(
      state.out,
      'drive web: --name "media-state" would write the perf over the session\'s state file media-state.json; pass another --name',
    );
    expect(actions(ws)).toEqual(["video-start"]);
    expect(stateOf(ws).video?.name).toBe("video-1");
    expect(stateOf(ws).perf).toBeUndefined();
  });

  it("a refused start in a new output directory leaves no directory behind", () => {
    const ws = workspace();
    expect(drive(ws, ["perf", "start", "--name", "media-state"]).code).toBe(1);
    const untracked = "### Error\nError: browser.startTracing: Something else failed\n";
    const failed = drive(ws, ["perf", "start"], {
      replies: { "run-code": { out: untracked, code: 1 } },
    });
    expect(failed).toEqual({
      code: 1,
      out: "drive web: browser.startTracing: Something else failed\n",
    });
    expect(existsSync(join(ws.top, ".aletha"))).toBe(false);
  });

  it("a trace Playwright no longer has is dropped on stop, naming perf start", () => {
    const ws = workspace();
    steps(ws, [["perf", "start"]]);
    rmSync(`${ws.log}.perf`); // The fake forgets the recording: `Tracing is not started`.
    const result = drive(ws, ["perf", "stop"]);
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: perf "perf-1" is gone: session "aletha" was restarted since perf start; run `aletha drive web perf start --session aletha` again',
    );
    expect(existsSync(join(out(ws), STATE))).toBe(false);
    expect(drive(ws, ["perf", "start"]).code).toBe(0);
  });

  it("a start Playwright refuses because it already records names close and keeps no state", () => {
    const ws = workspace();
    steps(ws, [["perf", "start"]]);
    rmSync(join(out(ws), STATE)); // Aletha forgets the recording; the fake still has it.
    const result = drive(ws, ["perf", "start"]);
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: session "aletha" already records a perf that Aletha has no state for (another --out, or its state file was removed); run `aletha drive web close --session aletha` and open the session again',
    );
    expect(existsSync(join(out(ws), STATE))).toBe(false);
  });

  it("a session that closed while the trace ran names open and attach and drops the trace", () => {
    const ws = workspace();
    steps(ws, [["perf", "start"]]);
    const notOpen = "The browser 'aletha' is not open, please run open first\n";
    const result = drive(ws, ["perf", "stop"], {
      replies: { "run-code": { out: notOpen, code: 1 } },
    });
    expect(result.code).toBe(1);
    expectOneLine(result.out, NOT_OPEN);
    expect(existsSync(join(out(ws), STATE))).toBe(false);
  });

  it("a trace Playwright reported but did not write is refused naming the file", () => {
    const ws = workspace();
    steps(ws, [["perf", "start"]]);
    const result = drive(ws, ["perf", "stop"], { env: { FAKE_PW_NO_FILE: "1" } });
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      `drive web: Playwright reported ${DIR}/perf-1.json but wrote no file`,
    );
    expect(existsSync(join(out(ws), STATE))).toBe(false);
  });

  it("a trace runs next to a video and a Playwright trace; stopping one keeps the others", () => {
    const ws = workspace();
    steps(ws, [
      ["video", "start"],
      ["trace", "start"],
      ["perf", "start"],
    ]);
    expect(Object.keys(stateOf(ws))).toEqual(["video", "trace", "perf"]);
    steps(ws, [["trace", "stop"]]);
    expect(Object.keys(stateOf(ws))).toEqual(["video", "perf"]);
    steps(ws, [["perf", "stop"]]);
    expect(Object.keys(stateOf(ws))).toEqual(["video"]);
    steps(ws, [["video", "stop"]]);
    expect(existsSync(join(out(ws), STATE))).toBe(false);
    for (const file of ["video-1.webm", "trace-1.zip", "perf-1.json"]) {
      expect(existsSync(join(out(ws), file)), file).toBe(true);
    }
  });

  it("open and close discard an unfinished trace, its partial file and the state", () => {
    const ws = workspace();
    for (const end of [["close"], ["open", "http://localhost:8080/"]]) {
      steps(ws, [["perf", "start"]]);
      writeFileSync(join(out(ws), "perf-1.json"), "partial");
      const result = drive(ws, end);
      expect(result.code).toBe(0);
      expect(result.out).toContain('drive web: discarded the unfinished perf "perf-1"\n');
      expect(existsSync(join(out(ws), STATE))).toBe(false);
      expect(existsSync(join(out(ws), "perf-1.json"))).toBe(false);
      rmSync(`${ws.log}.perf`); // The fake's browser is the same one; a real one ended.
    }
    expect(drive(ws, ["perf", "stop"]).code).toBe(1);
  });

  it("attach discards an unfinished trace like open does", async () => {
    const ws = workspace();
    const endpoint = await fakeEndpoint({ targets: ["page"] });
    steps(ws, [["perf", "start", "--name", "before"]]);
    const result = await driveAsync(ws, ["attach", endpoint.url]);
    expect(result.code).toBe(0);
    expect(result.out).toContain('drive web: discarded the unfinished perf "before"\n');
    expect(existsSync(join(out(ws), STATE))).toBe(false);
  });

  it("metrics prints the eight counters in order from one fixed function that collects garbage first", () => {
    const ws = workspace();
    expect(drive(ws, ["metrics", "--session", "s1"])).toEqual({ code: 0, out: LINES });
    expect(calls(ws).map((call) => call.args)).toEqual([
      ["cli", "-s=s1", "run-code", READ, "--raw"],
    ]);
    expect(READ.indexOf("HeapProfiler.collectGarbage")).toBeLessThan(
      READ.indexOf("Performance.getMetrics"),
    );
  });

  it("metrics with every --max at or above its counter exits 0 and sends the same function", () => {
    const ws = workspace();
    const max = ["--max", "Nodes=41", "--max", "JSHeapUsedSize=1491384", "--max", "Resources=0"];
    expect(drive(ws, ["metrics", ...max])).toEqual({ code: 0, out: LINES });
    expect(codes(ws)).toEqual([READ]);
  });

  it("metrics over a --max still prints the counters, then exits 1 naming each counter over its budget", () => {
    const ws = workspace();
    const one = drive(ws, ["metrics", "--max", "Nodes=40"]);
    expect(one).toEqual({
      code: 1,
      out: `${LINES}drive web: metric over --max: Nodes is 41 (max 40)\n`,
    });
    const max = ["--max", "JSHeapUsedSize=1", "--max", "Frames=1", "--max", "Documents=0"];
    const several = drive(ws, ["metrics", ...max]);
    expect(several).toEqual({
      code: 1,
      out: `${LINES}drive web: metric over --max: JSHeapUsedSize is 1491384 (max 1), Documents is 1 (max 0)\n`,
    });
    const twice = drive(ws, ["metrics", "--max", "Nodes=100", "--max", "Nodes=5"]);
    expect(twice.out).toBe(`${LINES}drive web: metric over --max: Nodes is 41 (max 5)\n`);
  });

  it("metrics refuses a --max that is not Name=number, before Playwright runs", () => {
    const ws = workspace();
    const values = [
      "Nodes",
      "Nodes=",
      "Nodes=-1",
      "Nodes=1.5",
      "Nodes=1e3",
      "Nodes=ten",
      "Nodes=5=6",
      "Nodes=1234567890123456",
      "Nodes = 5",
      "--filename=/tmp/x=1",
      "No\ndes",
      "",
    ];
    for (const value of values) {
      const result = drive(ws, ["metrics", `--max=${value}`]);
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: --max takes Name=number, e.g. Nodes=1500, got ${JSON.stringify(value)}`,
      );
    }
    expect(drive(ws, ["metrics", "--max", "--filename=/tmp/x=1"]).out).toBe(
      'drive web: --max takes Name=number, e.g. Nodes=1500, got "--filename=/tmp/x=1"\n',
    );
    expect(actions(ws)).toEqual([]);
  });

  it("metrics refuses a --max for a name that takes no budget, also next to a valid one, before Playwright runs", () => {
    const ws = workspace();
    const names = [
      "Bogus",
      "nodes",
      "Nodes ",
      "LayoutCount",
      "Timestamp",
      "--filename",
      "No\ndes",
      "",
    ];
    for (const name of names) {
      const result = drive(ws, ["metrics", "--max", "Nodes=100", `--max=${name}=1`]);
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: --max names no counter ${JSON.stringify(name)}; the counters that take a budget are ${BUDGETED}`,
      );
    }
    const reserved = drive(ws, ["metrics", "--max", "JSHeapTotalSize=1"]);
    expect(reserved.code).toBe(1);
    expectOneLine(
      reserved.out,
      "drive web: --max takes no budget for JSHeapTotalSize (what V8 reserved, not what the page holds); budget JSHeapUsedSize",
    );
    expect(actions(ws)).toEqual([]);
  });

  it("metrics reads the first line of the answer only: what the child wrote after it is not a counter", () => {
    const ws = workspace();
    const warning = "(node:1) Warning: something\n";
    expect(drive(ws, ["metrics"], answers(FAKE_COUNTERS, warning))).toEqual({
      code: 0,
      out: LINES,
    });
  });

  it("metrics refuses an answer without all eight counters, so a budget cannot pass on a counter never read", () => {
    const ws = workspace();
    const expects = "Aletha expects Playwright 1.65.1";
    const all =
      "Documents, Frames, JSEventListeners, LayoutObjects, Nodes, Resources, JSHeapUsedSize, JSHeapTotalSize";
    const noList = drive(ws, ["metrics"], {
      replies: { "run-code": { out: "undefined\n", code: 0 } },
    });
    expect(noList.code).toBe(1);
    expectOneLine(
      noList.out,
      `drive web: unexpected answer from \`playwright cli run-code\`: no counter ${all} in "undefined"; ${expects}`,
    );
    const object = drive(ws, ["metrics"], answers({ Nodes: 41 }));
    expect(object.out).toBe(
      `drive web: unexpected answer from \`playwright cli run-code\`: no counter ${all} in "{"Nodes":41}"; ${expects}\n`,
    );
    const broken: unknown[] = [
      ...FAKE_COUNTERS.filter(({ name }) => name !== "Nodes" && name !== "Frames"),
      { name: "Nodes", value: "41" },
      { name: "Frames", value: -1 },
      null,
      "Nodes",
    ];
    const missing = drive(ws, ["metrics", "--max", "Nodes=100000"], answers(broken));
    expect(missing.code).toBe(1);
    expect(missing.out).toMatch(
      /^drive web: unexpected answer from `playwright cli run-code`: no counter Frames, Nodes in "\[\{"name":"Timestamp".{60}"; Aletha expects Playwright 1\.65\.1\n$/,
    );
  });

  it("metrics on a session that is not open exits 1 with the not-open line", () => {
    const ws = workspace();
    const notOpen = "The browser 'aletha' is not open, please run open first\n";
    const result = drive(ws, ["metrics"], { replies: { "run-code": { out: notOpen, code: 1 } } });
    expect(result.code).toBe(1);
    expectOneLine(result.out, NOT_OPEN);
  });

  it("metrics takes no argument, and --max belongs to metrics alone", () => {
    const ws = workspace();
    expect(drive(ws, ["metrics", "Nodes=1"]).out).toContain(
      "error: too many arguments for 'metrics'",
    );
    expect(drive(ws, ["snapshot", "--max", "Nodes=1"])).toEqual({
      code: 1,
      out: "error: unknown option '--max'\n",
    });
    expect(actions(ws)).toEqual([]);
  });
});
