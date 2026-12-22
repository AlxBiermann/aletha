import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { meterRun, watchRun } from "./meter.ts";
import type { MeterReading } from "./meter.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SINCE = new Date("2026-01-05T10:00:00Z");

function omp(cwd: string, tokens: number): string {
  const timestamp = "2026-01-05T10:00:01.000Z";
  const usage = { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 };
  return [
    { type: "session", id: "s", cwd, timestamp },
    { type: "message", timestamp, message: { role: "assistant", model: "m", usage } },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
}

function claude(cwd: string): string {
  const usage = {
    input_tokens: 1,
    output_tokens: 20,
    cache_read_input_tokens: 300,
    cache_creation_input_tokens: 4000,
  };
  const message = { id: "a", model: "m", usage };
  return JSON.stringify({ type: "assistant", cwd, timestamp: "2026-01-05T10:00:01.000Z", message });
}

/** Writes session files below a scratch home and reads the meter of the work tree `/w/tree`. */
function meter(files: Record<string, string>, limit = 10_000): MeterReading {
  const home = mkdtempSync(join(tmpdir(), "aletha-factory-meter-"));
  temps.push(home);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  }
  return meterRun({ home, root: "/w/tree", since: SINCE, env: {}, limit });
}

describe("meterRun", () => {
  it("adds up every kind of token of the agent's sessions and its subagents, and of no other", () => {
    const sessions = ".omp/agent/sessions/x";
    const reading = meter({
      ".claude/projects/-w-tree/one.jsonl": claude("/w/tree"),
      [`${sessions}/two.jsonl`]: omp("/w/tree", 100),
      [`${sessions}/two/Helper.jsonl`]: omp("/w/tree", 50),
      [`${sessions}/other.jsonl`]: omp("/w/elsewhere", 90_000),
    });
    expect(reading).toEqual({ state: "within", tokens: 4321 + 150 });
  });

  it("is spent only over the limit", () => {
    const files = { ".omp/agent/sessions/x/a.jsonl": omp("/w/tree", 500) };
    expect(meter(files, 500)).toEqual({ state: "within", tokens: 500 });
    expect(meter(files, 499)).toEqual({ state: "spent", tokens: 500 });
  });

  it("is unknown without a session, and with one that holds no count", () => {
    expect(meter({})).toEqual({ state: "unknown", tokens: null });
    const [header = ""] = omp("/w/tree", 1).split("\n");
    expect(meter({ ".omp/agent/sessions/x/a.jsonl": header })).toMatchObject({ state: "unknown" });
  });
});

describe("a session file nobody can read", () => {
  it("makes the reading unknown, whatever the other sessions say", () => {
    const files = { ".omp/agent/sessions/x/a.jsonl": omp("/w/tree", 500) };
    expect(meter(files)).toMatchObject({ state: "within" });
    const home = mkdtempSync(join(tmpdir(), "aletha-factory-meter-"));
    temps.push(home);
    const dir = join(home, ".omp/agent/sessions/x");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.jsonl"), omp("/w/tree", 500));
    writeFileSync(join(dir, "b.jsonl"), omp("/w/tree", 500));
    // Longer than the longest string: reading it as text throws without a system call failing.
    truncateSync(join(dir, "b.jsonl"), 600 * 1024 * 1024);
    const reading = meterRun({ home, root: "/w/tree", since: SINCE, env: {}, limit: 10_000 });
    expect(reading).toEqual({ state: "unknown", tokens: null });
  });
});

const known = (tokens: number, limit = 100): MeterReading => ({
  state: tokens > limit ? "spent" : "within",
  tokens,
});
const UNKNOWN: MeterReading = { state: "unknown", tokens: null };

/**
 * Watches a run whose clock moves 5 s per reading: the readings in order, the last one repeated.
 * The run exits by itself after `exitAfter` readings, or when the watch stops it.
 */
async function watched(readings: MeterReading[], exitAfter = Infinity) {
  let seconds = 0;
  let reads = 0;
  let stoppedAt: number | null = null;
  let exit: () => void = () => undefined;
  const exited = new Promise<void>((resolve) => {
    exit = resolve;
  });
  const result = await watchRun({
    read: () => {
      reads += 1;
      seconds += 5;
      if (reads === exitAfter) exit();
      return readings[Math.min(reads, readings.length) - 1] ?? UNKNOWN;
    },
    exited,
    stop: () => {
      stoppedAt = seconds;
      exit();
    },
    // The next reading is due at once, but an exit that already happened is seen first.
    clock: { after: () => AbortSignal.timeout(0) },
    now: () => seconds * 1000,
  });
  return { ...result, stoppedAt };
}

describe("the watch ends the run", () => {
  it("at the first reading over its limit, and reports what it used by then", async () => {
    const result = await watched([known(40), known(90), known(130), known(150)]);
    expect(result).toEqual({ end: "budget-spent", stopped: true, tokens: 150, stoppedAt: 15 });
  });

  it("after more than a minute without a count", async () => {
    const result = await watched([UNKNOWN]);
    expect(result).toEqual({ end: "unmeasured", stopped: true, tokens: null, stoppedAt: 65 });
  });

  it("not for a first count that comes late, nor for a gap shorter than a minute", async () => {
    const late = Array.from({ length: 11 }, () => UNKNOWN);
    const result = await watched([...late, known(10), ...late, known(20)], 24);
    expect(result).toEqual({ end: null, stopped: false, tokens: 20, stoppedAt: null });
  });

  it("and judges one that exited first by the reading after its exit", async () => {
    const quick = (reading: MeterReading) =>
      watchRun({
        read: () => reading,
        exited: Promise.resolve(),
        stop: () => {
          throw new Error("nothing to stop");
        },
        clock: { after: () => new AbortController().signal },
        now: () => 0,
      });
    expect(await quick(known(101))).toMatchObject({ end: "budget-spent", stopped: false });
    expect(await quick(UNKNOWN)).toMatchObject({ end: "unmeasured", tokens: null });
    // A count read before does not stand for a session that is gone or unreadable at the end.
    const lost = await watched([known(90), known(95), UNKNOWN], 3);
    expect(lost).toMatchObject({ end: "unmeasured", tokens: null });
    expect(await quick(known(100))).toMatchObject({ end: null, tokens: 100 });
  });
});
