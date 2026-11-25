// Test harness of `aletha drive web`, shared by its test files: a fake Playwright executable, a
// temp git top level, a runner of the real CLI, and a fake DevTools endpoint for `attach`. Never
// starts a browser. Not a test file itself.
import { spawn, spawnSync } from "node:child_process";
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

const BIN = resolve(import.meta.dirname, "../bin.ts");

/**
 * A stand-in for the Playwright executable: logs each call (arguments, environment, the config
 * file `--config=` names) as a JSON line to `FAKE_PW_LOG` and answers with the reply that
 * `FAKE_PW_REPLIES` (JSON, action → { out, code }) holds for the action. Without one it answers
 * like Playwright 1.65.1 on success: `close` reports the session as not open, `attach` names the
 * session and the endpoint, `video-start` and `video-chapter` confirm, `video-stop` names the
 * video (`No videos were recorded.` when no `video-start` came before), anything else prints
 * nothing. On success it writes an empty file at `screenshot --filename=`, at the `video-start`
 * path on `video-stop`, and at the path of a `run-code` `tracing.stop({ path })`, unless
 * `FAKE_PW_NO_FILE` is set. It never starts a browser.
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
  attach: "### Session \`" + value("-s=") + "\` created, attached to \`" + value("--cdp=") + "\`.\\n",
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
  return { argv: [BIN, "drive", "web", ...args], spawnOptions: { cwd: ws.cwd, env } };
}

/** Runs `aletha drive web <args>` in `ws` against the fake Playwright. */
export function drive(ws: Workspace, args: readonly string[], options: DriveOptions = {}) {
  const { argv, spawnOptions } = driveCall(ws, args, options);
  const result = spawnSync(process.execPath, argv, { ...spawnOptions, encoding: "utf8" });
  if (result.error) throw result.error;
  return { code: result.status, out: result.stdout + result.stderr };
}

/**
 * Like `drive`, without blocking this process: for a test that answers the CLI itself, as
 * `fakeEndpoint` does.
 */
export function driveAsync(
  ws: Workspace,
  args: readonly string[],
  options: DriveOptions = {},
): Promise<{ code: number | null; out: string }> {
  const { argv, spawnOptions } = driveCall(ws, args, options);
  const child = spawn(process.execPath, argv, spawnOptions);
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
const TEXT = 0x1;
const CLOSE = 0x8;

/** One unmasked server frame with a payload below 64 KiB. */
function serverFrame(opcode: number, text = ""): Buffer {
  const payload = Buffer.from(text);
  const { length } = payload;
  const head =
    length < 126 ? [0x80 | opcode, length] : [0x80 | opcode, 126, length >> 8, length & 255];
  return Buffer.concat([Buffer.from(head), payload]);
}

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

/** `Target.targetCreated` for a target of `type`, as Chromium's DevTools send it. */
const targetCreated = (type: string) =>
  JSON.stringify({
    method: "Target.targetCreated",
    params: { targetInfo: { targetId: `fake-${type}`, type, title: "", url: "", attached: false } },
  });

/** How a fake endpoint differs from a Chromium-based app that has no window yet. */
export interface EndpointOptions {
  /** Status and body of `GET /json/version`, given the endpoint's `<host>:<port>`. */
  version?: (host: string) => { status: number; body: string };
  /** `false`: the DevTools socket answers 404 instead of upgrading. */
  upgrade?: boolean;
  /** `false`: `Target.setDiscoverTargets` is answered with an error. */
  discovery?: boolean;
  /** The types of the targets that exist when discovery is asked for. */
  targets?: readonly string[];
}

/** A fake DevTools endpoint on 127.0.0.1 at an ephemeral port. */
export interface FakeEndpoint {
  /** `http://127.0.0.1:<port>`. */
  url: string;
  /** What reached it, in order: the path of each HTTP request, `upgrade` for a socket. */
  requests: string[];
  /** Resolves once a client asked for target discovery: its wait has begun. */
  discovering: Promise<void>;
  /** Reports a new target of `type` on every open socket. */
  createTarget: (type: string) => void;
  /** Drops every open socket without a close handshake, as an app that quits does. */
  quit: () => void;
  close: () => Promise<void>;
}

/** What Chromium answers at `/json/version`: its DevTools socket on the same host and port. */
const chromiumVersion = (host: string) => ({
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
  for (const type of options.targets ?? []) socket.write(serverFrame(TEXT, targetCreated(type)));
  const refused = { code: -32601, message: "'Target.setDiscoverTargets' wasn't found" };
  const reply = options.discovery === false ? { id, error: refused } : { id, result: {} };
  socket.write(serverFrame(TEXT, JSON.stringify(reply)));
}

/** Serves an upgraded socket: discovery is answered and `asked` called, a close frame returned. */
function serveSocket(socket: Duplex, options: EndpointOptions, asked: () => void): void {
  let pending = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    for (let frame = clientFrame(pending); frame !== null; frame = clientFrame(pending)) {
      pending = pending.subarray(frame.size);
      if (frame.opcode === CLOSE) socket.end(serverFrame(CLOSE));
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
    const { port } = server.address() as AddressInfo;
    const version = (options.version ?? chromiumVersion)(`127.0.0.1:${String(port)}`);
    const { status, body } = request.url === "/json/version" ? version : { status: 404, body: "" };
    response.writeHead(status).end(body);
  });
  server.on("upgrade", (request, socket) => {
    requests.push("upgrade");
    socket.on("error", () => sockets.delete(socket));
    if (options.upgrade === false) {
      socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
      return;
    }
    const key = request.headers["sec-websocket-key"] ?? "";
    const accept = createHash("sha1").update(`${key}${WEBSOCKET_GUID}`).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sockets.add(socket);
    serveSocket(socket, options, wait.asked);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const quit = () => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
  };
  const endpoint: FakeEndpoint = {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    requests,
    discovering,
    createTarget: (type) => {
      for (const socket of sockets) socket.write(serverFrame(TEXT, targetCreated(type)));
    },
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
