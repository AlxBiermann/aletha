// Test harness of `aletha drive web`, shared by its test files: a fake Playwright executable, a
// temp git top level, a runner of the real CLI, and a fake DevTools endpoint for `attach`. Never
// starts a browser. Not a test file itself.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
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
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { expect } from "vitest";
import { runCli } from "../testing/index.ts";

const BIN = resolve(import.meta.dirname, "../bin.ts");

/**
 * What the fake Playwright answers to the counter read of `metrics`: `Performance.getMetrics` as
 * Chromium lists it, the eight counters Aletha prints among others it does not.
 */
export const FAKE_COUNTERS: readonly { name: string; value: number }[] = [
  { name: "Timestamp", value: 595808.702009 },
  { name: "Documents", value: 1 },
  { name: "Frames", value: 1 },
  { name: "JSEventListeners", value: 16 },
  { name: "LayoutObjects", value: 24 },
  { name: "Nodes", value: 41 },
  { name: "Resources", value: 0 },
  { name: "LayoutCount", value: 0 },
  { name: "JSHeapUsedSize", value: 1491384 },
  { name: "JSHeapTotalSize", value: 2179072 },
];

/**
 * A stand-in for the Playwright executable: logs each call (arguments, environment, the config
 * file `--config=` names) as a JSON line to `FAKE_PW_LOG` and answers with the reply that
 * `FAKE_PW_REPLIES` (JSON, action → { out, code }) holds for the action. Without one it answers
 * like Playwright 1.65.1 on success: `close` reports the session as not open, `attach` names the
 * session and the endpoint, `video-start` and `video-chapter` confirm, `video-stop` names the
 * video (`No videos were recorded.` when no `video-start` came before), anything else prints
 * nothing. On success it writes an empty file at `screenshot --filename=`, at the `video-start`
 * path on `video-stop`, and at the path of a `run-code` `tracing.stop({ path })`, unless
 * `FAKE_PW_NO_FILE` is set. Chrome's trace through `run-code`: a `startTracing(page, { path })`
 * while one runs and a `stopTracing()` while none runs fail with Playwright's two errors, a
 * `stopTracing()` writes the file the start named, and a `Performance.getMetrics` read answers
 * `FAKE_COUNTERS`. It never starts a browser.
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
const perf = process.env.FAKE_PW_LOG + ".perf";
const code = action === "run-code" ? args[3] ?? "" : "";
const perfPath = /startTracing\\(page, \\{ path: ("(?:[^"\\\\]|\\\\.)*")/.exec(code)?.[1];
const perfStop = code.includes("stopTracing()");
const refused = (call, why) => ({ out: "### Error\\nError: browser." + call + ": " + why + "\\n", code: 1 });
const scripted = () => {
  if (perfPath && existsSync(perf)) return refused("startTracing", "Cannot start recording trace while already recording trace.");
  if (perfStop && !existsSync(perf)) return refused("stopTracing", "Protocol error (Tracing.end): Tracing is not started");
  if (code.includes("Performance.getMetrics")) return { out: ${JSON.stringify(JSON.stringify(FAKE_COUNTERS))} + "\\n", code: 0 };
};
const defaults = {
  attach: "### Session \`" + value("-s=") + "\` created, attached to \`" + value("--cdp=") + "\`.\\n",
  close: "Browser '" + value("-s=") + "' is not open.\\n",
  "video-start": "Video recording started.\\n",
  "video-chapter": "Chapter '" + args[3] + "' added.\\n",
  "video-stop": existsSync(video) ? "- [Video](video.webm)\\n" : "No videos were recorded.\\n",
};
const reply = JSON.parse(process.env.FAKE_PW_REPLIES || "{}")[action] ?? scripted() ??
  { out: defaults[action] ?? "", code: 0 };
const files = [];
if (reply.code === 0) {
  files.push(value("--filename="));
  if (action === "video-start") writeFileSync(video, args[3]);
  if (action === "video-stop" && existsSync(video)) files.push(readFileSync(video, "utf8"));
  if (action === "video-stop") rmSync(video, { force: true });
  const trace = /tracing\\.stop\\(\\{ path: ("(?:[^"\\\\]|\\\\.)*")/.exec(args[3] ?? "")?.[1];
  if (trace) files.push(JSON.parse(trace));
  if (perfStop && existsSync(perf)) files.push(readFileSync(perf, "utf8"));
  if (perfStop) rmSync(perf, { force: true });
  if (perfPath) writeFileSync(perf, JSON.parse(perfPath));
}
if (!process.env.FAKE_PW_NO_FILE) for (const file of files) if (file) writeFileSync(file, "");
process.stdout.write(reply.out);
process.exitCode = reply.code;
`;

/** The environment without inherited git, Playwright and Aletha variables. */
const BASE_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(GIT_|PLAYWRIGHT_|ALETHA_|PWTEST_)/.test(name)),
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-drive-web-")));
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

/** What a run gets: the fake Playwright's replies by action, and extra environment. */
interface DriveOptions {
  replies?: Record<string, Reply>;
  env?: Record<string, string>;
}

/** The CLI's arguments and spawn options of a run in `ws` against the fake Playwright. */
function driveCall(ws: Workspace, args: readonly string[], options: DriveOptions) {
  const env = {
    ...BASE_ENV,
    ALETHA_PLAYWRIGHT: ws.fake,
    FAKE_PW_LOG: ws.log,
    FAKE_PW_REPLIES: JSON.stringify(options.replies ?? {}),
    ...options.env,
  };
  return { args: ["drive", "web", ...args], spawnOptions: { cwd: ws.cwd, env } };
}

/** Runs `aletha drive web <args>` in `ws` against the fake Playwright. */
export function drive(ws: Workspace, args: readonly string[], options: DriveOptions = {}) {
  const { args: cliArgs, spawnOptions } = driveCall(ws, args, options);
  const result = runCli(cliArgs, spawnOptions);
  return { code: result.status, out: result.stdout + result.stderr };
}

/**
 * Like `drive`, without blocking this process: for a test that answers the CLI itself, as
 * `fakeEndpoint` does.
 */
export function driveAsync(ws: Workspace, args: readonly string[], options: DriveOptions = {}) {
  const { args: cliArgs, spawnOptions } = driveCall(ws, args, options);
  return cliAsync(cliArgs, spawnOptions.cwd, spawnOptions.env);
}

/** Runs `aletha <args>` in `cwd` in a process of its own, without blocking this one. */
export function cliAsync(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = BASE_ENV,
): Promise<{ code: number | null; out: string }> {
  const child = spawn(process.execPath, [BIN, ...args], { cwd, env });
  const output = { out: "", err: "" };
  child.stdout.on("data", (chunk: Buffer) => (output.out += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output.err += chunk.toString()));
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      resolve({ code, out: output.out + output.err });
    });
  });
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
export const out = (ws: Workspace, session = "aletha") =>
  join(ws.top, ".aletha/.cache/drive", session);

/** Output that is exactly one line, without a stack frame. */
export function expectOneLine(text: string, expected: string): void {
  expect(text.trimEnd().split("\n")).toEqual([expected]);
  expect(text).not.toMatch(/^\s+at\s/m);
}

/** The value RFC 6455 appends to the client's key to form `Sec-WebSocket-Accept`. */
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CONTINUATION = 0x0;
const TEXT = 0x1;
const CLOSE = 0x8;
const PING = 0x9;
const FINAL = 0x80;

/** The header of an unmasked frame: 7, 16 or 64 bits of length, as the payload needs. */
function frameHead(first: number, length: number): number[] {
  if (length < 126) return [first, length];
  if (length < 65536) return [first, 126, length >> 8, length & 255];
  const low = [length >>> 24, (length >> 16) & 255, (length >> 8) & 255, length & 255];
  return [first, 127, 0, 0, 0, 0, ...low];
}

/** One unmasked server frame; `final` is off for a fragment that another frame continues. */
function serverFrame(opcode: number, text = "", final = FINAL): Buffer {
  const payload = Buffer.from(text);
  return Buffer.concat([Buffer.from(frameHead(final | opcode, payload.length)), payload]);
}

/** `text` as one message in two fragments with a ping between them, as RFC 6455 allows. */
function fragmented(text: string): Buffer {
  const half = Math.floor(text.length / 2);
  return Buffer.concat([
    serverFrame(TEXT, text.slice(0, half), 0),
    serverFrame(PING),
    serverFrame(CONTINUATION, text.slice(half)),
  ]);
}

/** A page target as one message of `count` empty fragments and a last one that holds it all. */
export function manyFragments(count: number): Buffer {
  const empty = Array.from({ length: count - 1 }, () => serverFrame(CONTINUATION, "", 0));
  const last = serverFrame(CONTINUATION, targetCreated("page"));
  return Buffer.concat([serverFrame(TEXT, "", 0), ...empty, last]);
}

/** Only the header of a text frame that announces `bytes` of payload; the payload never comes. */
export const frameHeader = (bytes: number) => Buffer.from(frameHead(FINAL | TEXT, bytes));

/** The first client frame in `buffer` (masked, below 64 KiB), or null while it is incomplete. */
function clientFrame(buffer: Buffer): { opcode: number; text: string; size: number } | null {
  if (buffer.length < 4) return null;
  const short = buffer.readUInt8(1) & 0x7f;
  const start = short === 126 ? 8 : 6;
  const size = start + (short === 126 ? buffer.readUInt16BE(2) : short);
  if (buffer.length < size) return null;
  const mask = buffer.subarray(start - 4, start);
  const payload = buffer.subarray(start, size).map((byte, i) => byte ^ mask.readUInt8(i % 4));
  return { opcode: buffer.readUInt8(0) & 0x0f, text: Buffer.from(payload).toString(), size };
}

/** `Target.targetCreated` for a target of `type` at `url`, as Chromium's DevTools send it. */
const targetCreated = (type: string, url = "") =>
  JSON.stringify({
    method: "Target.targetCreated",
    params: { targetInfo: { targetId: `fake-${type}`, type, title: "", url, attached: false } },
  });

/** What `GET /json/version` answers: status, body, and `Location` for a redirect. */
interface VersionAnswer {
  status: number;
  body: string;
  location?: string;
}

/** How a fake endpoint differs from a Chromium-based app that has no window yet. */
export interface EndpointOptions {
  /** The answer of `GET /json/version`, given the request's `Host` (`<host>:<port>`). */
  version?: (host: string) => VersionAnswer;
  /**
   * `false`: the DevTools socket answers 404 instead of upgrading. `"bad-accept"`: it upgrades
   * with a `Sec-WebSocket-Accept` that does not belong to the client's key.
   */
  upgrade?: boolean | "bad-accept";
  /** `false`: `Target.setDiscoverTargets` is answered with an error. */
  discovery?: boolean;
  /** The types of the targets that exist when discovery is asked for. */
  targets?: readonly string[];
  /** The URL of those targets; one above 64 KiB makes their frames carry a 64-bit length. */
  targetUrl?: string;
  /** The types of targets reported in the very write that answers the upgrade. */
  early?: readonly string[];
}

/** A fake DevTools endpoint on 127.0.0.1 at an ephemeral port. */
export interface FakeEndpoint {
  /** `http://127.0.0.1:<port>`. */
  url: string;
  /** What reached it, in order: the path of each HTTP request, `upgrade` for a socket. */
  requests: string[];
  /** Resolves once a client asked for target discovery: its wait has begun. */
  discovering: Promise<void>;
  /** Reports a new target of `type` at `url` on every open socket, as a fragmented message. */
  createTarget: (type: string, url?: string) => void;
  /**
   * Sends a close frame on every open socket and keeps the connection; with `then`, a new target
   * of that type follows in the same write.
   */
  sayClose: (then?: string) => void;
  /** Writes `bytes` as they are on every open socket. */
  send: (bytes: Buffer) => void;
  /** Drops every open socket without a close handshake, as an app that quits does. */
  quit: () => void;
  close: () => Promise<void>;
}

/** What Chromium answers at `/json/version`: its DevTools socket on the same host and port. */
const chromiumVersion = (host: string): VersionAnswer => ({
  status: 200,
  body: JSON.stringify({
    Browser: "Chrome/156.0.0.0",
    "Protocol-Version": "1.3",
    webSocketDebuggerUrl: `ws://${host}/devtools/browser/fake`,
  }),
});

/** Answers one text frame, the discovery request: the existing targets, then the reply. */
function answerDiscovery(socket: Duplex, text: string, options: EndpointOptions): void {
  const { id } = JSON.parse(text) as { id: number };
  for (const type of options.targets ?? []) {
    socket.write(serverFrame(TEXT, targetCreated(type, options.targetUrl)));
  }
  const refused = { code: -32601, message: "'Target.setDiscoverTargets' wasn't found" };
  const reply = options.discovery === false ? { id, error: refused } : { id, result: {} };
  socket.write(serverFrame(TEXT, JSON.stringify(reply)));
}

/** Serves an upgraded socket: each text frame is a discovery request, answered; then `asked`. */
function serveSocket(socket: Duplex, options: EndpointOptions, asked: () => void): void {
  let pending = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    for (let frame = clientFrame(pending); frame !== null; frame = clientFrame(pending)) {
      pending = pending.subarray(frame.size);
      if (frame.opcode !== TEXT) continue;
      answerDiscovery(socket, frame.text, options);
      asked();
    }
  });
}

const endpoints: FakeEndpoint[] = [];

/** Closes every endpoint `fakeEndpoint` made; register with `afterEach(closeEndpoints)`. */
export async function closeEndpoints(): Promise<void> {
  await Promise.all(endpoints.splice(0).map((endpoint) => endpoint.close()));
}

/**
 * Completes the WebSocket handshake on `socket`, the `early` targets in the same write; answers
 * 404 when the endpoint refuses the upgrade.
 */
function upgraded(key: string | undefined, socket: Duplex, options: EndpointOptions): boolean {
  if (options.upgrade === false) {
    socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    return false;
  }
  const answered = options.upgrade === "bad-accept" ? "another-key" : (key ?? "");
  const accept = createHash("sha1").update(`${answered}${WEBSOCKET_GUID}`).digest("base64");
  const answer = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
  const early = (options.early ?? []).map((type) => serverFrame(TEXT, targetCreated(type)));
  socket.write(Buffer.concat([Buffer.from(answer), ...early]));
  return true;
}

/**
 * Starts a fake DevTools endpoint: `GET /json/version` and, with the WebSocket upgrade completed
 * by hand, target discovery on its browser socket. Without options it is an app with no window.
 */
export async function fakeEndpoint(options: EndpointOptions = {}): Promise<FakeEndpoint> {
  const sockets = new Set<Duplex>();
  const requests: string[] = [];
  const wait = { asked: (): void => undefined };
  const discovering = new Promise<void>((resolve) => (wait.asked = resolve));
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    const version = (options.version ?? chromiumVersion)(request.headers.host ?? "");
    const notFound: VersionAnswer = { status: 404, body: "" };
    const { status, body, location } = request.url === "/json/version" ? version : notFound;
    response.writeHead(status, location === undefined ? {} : { location }).end(body);
  });
  server.on("upgrade", (request, socket) => {
    requests.push("upgrade");
    socket.on("error", () => sockets.delete(socket));
    if (!upgraded(request.headers["sec-websocket-key"], socket, options)) return;
    sockets.add(socket);
    serveSocket(socket, options, wait.asked);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const send = (frame: Buffer) => {
    for (const socket of sockets) socket.write(frame);
  };
  const quit = () => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
  };
  const endpoint: FakeEndpoint = {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    requests,
    discovering,
    createTarget: (type, url) => {
      send(fragmented(targetCreated(type, url)));
    },
    sayClose: (then) => {
      const after = then === undefined ? [] : [serverFrame(TEXT, targetCreated(then))];
      send(Buffer.concat([serverFrame(CLOSE), ...after]));
    },
    send,
    quit,
    close: () => {
      quit();
      server.closeAllConnections();
      return new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
  endpoints.push(endpoint);
  return endpoint;
}
