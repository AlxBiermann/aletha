import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Absolute repo root, derived from this file's location (tools/lib/sh.mjs). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function childEnv(opts) {
  if (opts.replaceEnv) return opts.env ?? {};
  return opts.env ? { ...process.env, ...opts.env } : process.env;
}

/**
 * Runs a command synchronously and never throws. Returns `{ code, stdout, stderr, out }`:
 * parsers read `stdout`; `out` is stdout followed by stderr (plus a note on timeout, spawn error
 * or signal) for messages. `code` is the exit status, 124 on timeout, 1 on spawn error or signal.
 * `opts.env` is merged over `process.env`; with `opts.replaceEnv` it is the child's whole
 * environment instead.
 */
export function run(cmd, args = [], opts = {}) {
  const result = spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    input: opts.input,
    timeout: opts.timeout,
    env: childEnv(opts),
    shell: opts.shell ?? false,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const out = stdout + stderr;
  const sep = out ? "\n" : "";
  const done = (code, note = "") => ({ code, stdout, stderr, out: `${out}${note}` });
  if (result.error) {
    if (result.error.code === "ETIMEDOUT") {
      return done(124, `\n${cmd}: timed out after ${opts.timeout} ms`);
    }
    return done(1, `${sep}${cmd}: ${result.error.message}`);
  }
  if (result.status === null) return done(1, `${sep}${cmd}: killed by ${result.signal}`);
  return done(result.status);
}

/** Signals a launcher passes on to the child it started (#532). */
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"];
/** Milliseconds a child may take to end after a passed-on signal before it gets SIGKILL. */
const GRACE_MS = 5000;

/**
 * Installs SIGINT, SIGTERM and SIGHUP handlers that pass each signal on to `target.child` and,
 * `grace` ms after the first, send SIGKILL to the child's pid and close its pipes. The caller
 * installs them before it spawns: a handler runs only from the event loop, after the synchronous
 * spawn set `target.child`, so a signal that arrives before the child has a pid is passed on the
 * moment it has one, never lost (#217's handlers-before-spawn). Returns `received()`, the first
 * signal or null, and `release()`, which removes the handlers and the pending SIGKILL.
 */
function forwardSignals(target, grace) {
  let received = null;
  let deadline = null;
  const kill = () => {
    target.child?.kill("SIGKILL");
    target.child?.stdout?.destroy();
    target.child?.stderr?.destroy();
  };
  const handler = (signal) => {
    received ??= signal;
    target.child?.kill(signal);
    if (deadline !== null) return;
    deadline = AbortSignal.timeout(grace);
    deadline.addEventListener("abort", kill, { once: true });
  };
  for (const signal of FORWARDED) process.on(signal, handler);
  const release = () => {
    for (const signal of FORWARDED) process.removeListener(signal, handler);
    deadline?.removeEventListener("abort", kill);
  };
  return { received: () => received, release };
}

/** `run`'s result for a child that ended as `ending` says, with what it printed. Pure. */
function settle(cmd, opts, { stdout, stderr }, ending) {
  const out = stdout + stderr;
  const sep = out ? "\n" : "";
  const done = (code, note = "") => ({ code, stdout, stderr, out: `${out}${note}` });
  if (ending.received !== null) {
    return { ...done(128 + constants.signals[ending.received]), signal: ending.received };
  }
  if (ending.deadline?.aborted) return done(124, `\n${cmd}: timed out after ${opts.timeout} ms`);
  if (ending.error !== null) return done(1, `${sep}${cmd}: ${ending.error.message}`);
  if (ending.code === null) return done(1, `${sep}${cmd}: killed by ${ending.signal}`);
  return done(ending.code);
}

/**
 * Spawns `cmd` as `run` does, but asynchronously and as the leader of its own process group
 * (`detached`: a new session), so a signal sent to the caller's group (Ctrl-C in a terminal, a
 * harness that ends a hook's group) reaches it once, passed on by the caller: delivered twice, the
 * second could end the bundle by default while its handler is still ending its checks (measured
 * with a SIGINT to the pre-push hook's group, #532). At `opts.timeout` ms (`ending.deadline`) it
 * gets SIGTERM, as `spawnSync`'s timeout sends. Null with `ending.error` if `spawn` threw.
 */
function start(cmd, args, opts, ending) {
  try {
    const options = { cwd: opts.cwd ?? ROOT, env: childEnv(opts), shell: opts.shell ?? false };
    if (opts.timeout !== undefined) ending.deadline = AbortSignal.timeout(opts.timeout);
    return spawn(cmd, args, { ...options, stdio: "pipe", detached: true, signal: ending.deadline });
  } catch (error) {
    ending.error = error;
    return null;
  }
}

/**
 * `run` for a launcher (`pnpm gate`, the stop hook): the same result, as a promise, while SIGINT,
 * SIGTERM and SIGHUP to this process are passed on to the child, which ends on them; one that does
 * not end within `opts.grace` ms (default 5000) gets SIGKILL. `spawnSync` blocks the event loop,
 * so no handler could run while `run` waits. The handlers exist from before the spawn until the
 * child ended. When this process got such a signal, the result names the first as `signal` and
 * `code` is its conventional exit code (128 + its number); the caller exits with it.
 */
export function runForwarding(cmd, args = [], opts = {}) {
  const target = { child: null };
  const signals = forwardSignals(target, opts.grace ?? GRACE_MS);
  const ending = { error: null, deadline: undefined };
  const collected = { stdout: "", stderr: "" };
  return new Promise((resolve) => {
    const finish = (code, signal) => {
      signals.release();
      resolve(
        settle(cmd, opts, collected, { ...ending, code, signal, received: signals.received() }),
      );
    };
    const child = start(cmd, args, opts, ending);
    if (child === null) {
      finish(null, null);
      return;
    }
    target.child = child;
    child.stdout.setEncoding("utf8").on("data", (chunk) => (collected.stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (collected.stderr += chunk));
    child.stdin.on("error", () => undefined);
    child.stdin.end(opts.input ?? "");
    child.on("error", (error) => (ending.error = error));
    child.on("close", finish);
  });
}

/** Blocks this process for `ms` milliseconds (the ticket tools' polls and re-reads). */
export function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
