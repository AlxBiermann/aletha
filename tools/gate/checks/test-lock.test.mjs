import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquire } from "./test-lock.mjs";

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A lock path in a fresh temp dir; the lock itself does not exist yet. */
function lockDir() {
  const base = mkdtempSync(join(tmpdir(), "aletha-lock-test-"));
  temps.push(base);
  return join(base, "lock");
}

const holder = (dir) => readFileSync(join(dir, "pid"), "utf8");
/** A `sleep` for locks that must be taken without waiting. */
const noSleep = (ms) => {
  throw new Error(`slept ${String(ms)} ms`);
};

describe("the test row's lock", () => {
  it("is taken when free, holds the pid, and is gone once released", () => {
    const dir = lockDir();
    const release = acquire(dir, { pid: 111, sleep: noSleep });
    expect(existsSync(dir)).toBe(true);
    expect(holder(dir)).toBe("111");
    release();
    expect(existsSync(dir)).toBe(false);
  });

  it("waits while a live holder has it, then takes it", () => {
    const dir = lockDir();
    const first = acquire(dir, { pid: 111 });
    const slept = [];
    const sleep = (ms) => {
      slept.push(ms);
      first();
    };
    acquire(dir, { pid: 222, alive: () => true, sleep });
    expect(slept).toEqual([250]);
    expect(holder(dir)).toBe("222");
  });

  it("tells once whom it waits for, before the first sleep", () => {
    const dir = lockDir();
    const first = acquire(dir, { pid: 111 });
    const events = [];
    const sleep = () => {
      events.push("sleep");
      if (events.filter((event) => event === "sleep").length === 2) first();
    };
    const waiting = (holder) => events.push(`waiting for ${String(holder)}`);
    acquire(dir, { pid: 222, alive: () => true, sleep, waiting });
    expect(events).toEqual(["waiting for 111", "sleep", "sleep"]);
  });

  it("takes a dead holder's lock without waiting", () => {
    const dir = lockDir();
    acquire(dir, { pid: 111 });
    acquire(dir, { pid: 222, alive: (pid) => pid !== 111, sleep: noSleep });
    expect(holder(dir)).toBe("222");
  });

  it("waits on a lock without a pid younger than 5 s", () => {
    const dir = lockDir();
    mkdirSync(dir);
    const now = () => statSync(dir).mtimeMs + 4000;
    const slept = [];
    const sleep = (ms) => {
      slept.push(ms);
      rmSync(dir, { recursive: true });
    };
    acquire(dir, { pid: 222, now, sleep });
    expect(slept).toEqual([250]);
    expect(holder(dir)).toBe("222");
  });

  it("takes a lock without a pid older than 5 s", () => {
    const dir = lockDir();
    mkdirSync(dir);
    const now = () => statSync(dir).mtimeMs + 6000;
    acquire(dir, { pid: 222, now, sleep: noSleep });
    expect(holder(dir)).toBe("222");
  });

  it("leaves the lock to a holder that took it over on release", () => {
    const dir = lockDir();
    const release = acquire(dir, { pid: 111 });
    writeFileSync(join(dir, "pid"), "222");
    release();
    expect(holder(dir)).toBe("222");
  });
});
