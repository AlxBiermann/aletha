// Test harness of `trellis drive web`, shared by its test files: a fake Playwright executable, a
// temp git top level, and a runner of the real CLI. Never starts a browser. Not a test file itself.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect } from "vitest";

const BIN = resolve(import.meta.dirname, "../bin.ts");

/**
 * Options for every `describe` of these tests: each test runs the CLI (and the fake Playwright) as
 * child processes, which on a loaded machine outlasts vitest's 5 s default (as in
 * tools/evidence.test.mjs).
 */
export const SPAWNS = { timeout: 30_000 };

/**
 * A stand-in for the Playwright executable: logs each call (arguments, environment, the config
 * file `--config=` names) as a JSON line to `FAKE_PW_LOG` and answers with the reply that
 * `FAKE_PW_REPLIES` (JSON, action → { out, code }) holds for the action. Without one it answers
 * like Playwright 1.65.1 on success: `close` reports the session as not open, `video-start` and
 * `video-chapter` confirm, `video-stop` names the video (`No videos were recorded.` when no
 * `video-start` came before), anything else prints nothing. On success it writes an empty file at
 * `screenshot --filename=`, at the `video-start` path on `video-stop`, and at the path of a
 * `run-code` `tracing.stop({ path })`, unless `FAKE_PW_NO_FILE` is set. It never starts a browser.
 */
const FAKE_PLAYWRIGHT = `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const action = args[2];
const value = (prefix) => args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
const configFile = value("--config=");
const config = configFile ? JSON.parse(readFileSync(configFile, "utf8")) : null;
appendFileSync(process.env.FAKE_PW_LOG, JSON.stringify({ args, env: process.env, config }) + "\\n");
const video = process.env.FAKE_PW_LOG + ".video";
const defaults = {
  close: "Browser '" + value("-s=") + "' is not open.\\n",
  "video-start": "Video recording started.\\n",
  "video-chapter": "Chapter '" + args[3] + "' added.\\n",
  "video-stop": existsSync(video) ? "- [Video](video.webm)\\n" : "No videos were recorded.\\n",
};
const reply = JSON.parse(process.env.FAKE_PW_REPLIES || "{}")[action] ??
  { out: defaults[action] ?? "", code: 0 };
const files = [];
if (reply.code === 0) {
  files.push(value("--filename="));
  if (action === "video-start") writeFileSync(video, args[3]);
  if (action === "video-stop" && existsSync(video)) files.push(readFileSync(video, "utf8"));
  if (action === "video-stop") rmSync(video, { force: true });
  const trace = /tracing\\.stop\\(\\{ path: ("(?:[^"\\\\]|\\\\.)*")/.exec(args[3] ?? "")?.[1];
  if (trace) files.push(JSON.parse(trace));
}
if (!process.env.FAKE_PW_NO_FILE) for (const file of files) if (file) writeFileSync(file, "");
process.stdout.write(reply.out);
process.exitCode = reply.code;
`;

/** The environment without inherited git, Playwright and Trellis variables. */
const BASE_ENV = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(GIT_|PLAYWRIGHT_|TRELLIS_|PWTEST_)/.test(name),
  ),
);

export interface Call {
  args: string[];
  env: Record<string, string>;
  config: Record<string, unknown> | null;
}

export interface Reply {
  out: string;
  code: number;
}

const temps: string[] = [];

/** Removes every temp directory `tempDir` made; register with `afterEach(cleanTemps)`. */
export function cleanTemps(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "trellis-drive-web-")));
  temps.push(dir);
  return dir;
}

/** A test layout: the fake Playwright `fake`, its call log `log`, and the working directory. */
export interface Workspace {
  top: string;
  cwd: string;
  fake: string;
  log: string;
}

/** A git top level `top` (a `.git` folder is enough) with the working directory `cwd` below it. */
export function workspace(): Workspace {
  const top = tempDir();
  mkdirSync(join(top, ".git"));
  const cwd = join(top, "app");
  mkdirSync(cwd);
  const tools = tempDir();
  const fake = join(tools, "playwright");
  writeFileSync(fake, FAKE_PLAYWRIGHT);
  chmodSync(fake, 0o755);
  return { top, cwd, fake, log: join(tools, "calls.jsonl") };
}

/** Runs `trellis drive web <args>` in `ws` against the fake Playwright. */
export function drive(
  ws: Workspace,
  args: readonly string[],
  {
    replies = {},
    env = {},
  }: { replies?: Record<string, Reply>; env?: Record<string, string> } = {},
) {
  const result = spawnSync(process.execPath, [BIN, "drive", "web", ...args], {
    cwd: ws.cwd,
    encoding: "utf8",
    env: {
      ...BASE_ENV,
      TRELLIS_PLAYWRIGHT: ws.fake,
      FAKE_PW_LOG: ws.log,
      FAKE_PW_REPLIES: JSON.stringify(replies),
      ...env,
    },
  });
  if (result.error) throw result.error;
  return { code: result.status, out: result.stdout + result.stderr };
}

export function calls(ws: Workspace): Call[] {
  if (!existsSync(ws.log)) return [];
  return readFileSync(ws.log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Call);
}

/** The action of each logged call: `cli -s=<session> <action> …`. */
export const actions = (ws: Workspace) => calls(ws).map((call) => call.args[2]);

/** The default output directory of `session` in `ws`. */
export const out = (ws: Workspace, session = "trellis") =>
  join(ws.top, ".trellis/.cache/drive", session);

/** Output that is exactly one line, without a stack frame. */
export function expectOneLine(text: string, expected: string): void {
  expect(text.trimEnd().split("\n")).toEqual([expected]);
  expect(text).not.toMatch(/^\s+at\s/m);
}
