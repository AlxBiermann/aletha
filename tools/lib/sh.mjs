import { spawnSync } from "node:child_process";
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

/** Blocks this process for `ms` milliseconds (the ticket tools' polls and re-reads). */
export function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
