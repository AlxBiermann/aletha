// The machine-wide lock of the `test` row (#670): one suite at a time per machine, so each run
// may take all the cores instead of a cap for gates side by side (test-workers.mjs). The lock is
// a directory, made in one step by `mkdir`, holding the holder's pid in `pid`. A waiter takes it
// over from a holder that is no longer alive, or from one that died between making the directory
// and writing its pid (no `pid` for more than 5 s). There is no wait limit: the gate's budget ends
// a waiting row.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The lock directory's name under the OS temp dir (`test.mjs`). */
export const LOCK_NAME = "aletha-test-lock";

/** Milliseconds between two tries while another live holder has the lock. */
const RETRY_MS = 250;
/** Milliseconds a lock without a `pid` file is left to its maker before a waiter takes it. */
const PIDLESS_MS = 5000;

/** Whether process `pid` runs; one of another user (`EPERM`) does too. */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Blocks this thread for `ms` milliseconds. */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The pid `dir/pid` names; null when there is no such file or it holds no pid. */
function owner(dir) {
  let text;
  try {
    text = readFileSync(join(dir, "pid"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  return /^[1-9][0-9]*$/.test(text) ? Number(text) : null;
}

/** Whether the lock at `dir` may be taken over: its holder is gone, or `dir` itself is. */
function abandoned(dir, alive, now) {
  const pid = owner(dir);
  if (pid !== null) return !alive(pid);
  try {
    return statSync(dir).mtimeMs < now() - PIDLESS_MS;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
}

/** Makes `dir`, the lock, in one step: whether this call made it (false: it is there already). */
function make(dir) {
  try {
    mkdirSync(dir);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return false;
  }
}

/**
 * Takes the lock at `dir`, waiting while a live holder has it, and returns `release()`, which
 * removes `dir` only while it still names this holder (a waiter that took it over keeps it).
 * `hooks` replace the holder's `pid`, `alive(pid)`, `sleep(ms)` and `now()` (tests);
 * `waiting(holder)` is called once, before the first sleep, with the holder's pid or null.
 */
export function acquire(dir, hooks = {}) {
  const { pid = process.pid, alive = isAlive, sleep = pause, now = Date.now } = hooks;
  let tell = hooks.waiting;
  while (!make(dir)) {
    if (abandoned(dir, alive, now)) {
      rmSync(dir, { recursive: true, force: true });
    } else {
      tell?.(owner(dir));
      tell = undefined;
      sleep(RETRY_MS);
    }
  }
  writeFileSync(join(dir, "pid"), String(pid));
  return () => {
    if (owner(dir) === pid) rmSync(dir, { recursive: true, force: true });
  };
}
