import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import type { Duplex } from "node:stream";

// The two requests `attach` makes to an app's DevTools port, both on `node:http` with no agent:
// no redirect is followed, no proxy setting applies, and each connection can be dropped at will.
// The WebSocket client is written by hand for that last reason: Node's `WebSocket` waits for the
// peer's close frame, so a peer that never sends one would keep the process alive.

/** The value RFC 6455 appends to the client's key to form `Sec-WebSocket-Accept`. */
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const TEXT = 0x1;
const CLOSE = 0x8;
/** Opcodes from here on are control frames (close, ping, pong): never part of a message. */
const CONTROL = 0x8;
/**
 * The most bytes an answer may hold: the body of the `GET`, one frame, one message. Chromium's
 * `/json/version` and its target events are a few hundred bytes; a peer that sends more is
 * refused instead of buffered.
 */
const MAX_BYTES = 4 * 1024 * 1024;
/**
 * The most frames one message may come in. Chromium sends each DevTools message in one frame; a
 * peer that never ends a message of empty fragments would otherwise be read without a bound.
 */
const MAX_FRAGMENTS = 64;

/**
 * Status and body of `GET <url>`; rejects when nothing answers or `signal` aborts. A body above
 * `MAX_BYTES` is not read to its end: it counts as empty.
 */
export function httpGet(
  url: string,
  signal: AbortSignal,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const get = request(url, { agent: false, signal }, (response) => {
      const status = response.statusCode ?? 0;
      const chunks: Buffer[] = [];
      let held = 0;
      response.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        held += chunk.length;
        if (held <= MAX_BYTES) return;
        resolve({ status, body: "" });
        get.destroy();
      });
      response.on("error", reject);
      response.on("close", () => {
        reject(new Error("the connection closed before the answer was complete"));
      });
      response.on("end", () => {
        resolve({ status, body: Buffer.concat(chunks).toString() });
      });
    });
    get.on("error", reject);
    get.end();
  });
}

/** One masked client text frame; `text` must stay below 126 bytes. */
function textFrame(text: string): Buffer {
  const mask = randomBytes(4);
  const payload = Buffer.from(text).map((byte, i) => byte ^ mask.readUInt8(i % 4));
  return Buffer.concat([Buffer.from([0x80 | TEXT, 0x80 | payload.length]), mask, payload]);
}

/** One frame a server sent (never masked). */
interface Frame {
  readonly final: boolean;
  readonly opcode: number;
  readonly payload: Buffer;
  /** Bytes of `buffer` the frame takes. */
  readonly size: number;
}

/** The payload length a frame header announces: 7 bits, or the 16 or 64 bits that follow. */
function payloadLength(buffer: Buffer, short: number): number {
  if (short < 126) return short;
  return short === 126 ? buffer.readUInt16BE(2) : Number(buffer.readBigUInt64BE(2));
}

/** What the start of a buffer holds: a whole frame, not enough bytes yet, or too many announced. */
type Step = { readonly frame: Frame } | "incomplete" | "oversized";

/** The first server frame in `buffer`; a frame that announces more than `MAX_BYTES` is refused. */
function nextFrame(buffer: Buffer): Step {
  if (buffer.length < 2) return "incomplete";
  const short = buffer.readUInt8(1) & 0x7f;
  const header = short === 126 ? 4 : short === 127 ? 10 : 2;
  if (buffer.length < header) return "incomplete";
  const length = payloadLength(buffer, short);
  if (length > MAX_BYTES) return "oversized";
  const size = header + length;
  if (buffer.length < size) return "incomplete";
  const first = buffer.readUInt8(0);
  const payload = buffer.subarray(header, size);
  return { frame: { final: (first & 0x80) !== 0, opcode: first & 0x0f, payload, size } };
}

/** Why a socket ended: before it could be used, or after it had opened. */
export type SocketEnd = "failed" | "closed";

/** What a frame reader reports: each complete message, and the one thing that ends reading. */
interface Reading {
  readonly message: (text: string) => void;
  readonly ended: (end: SocketEnd) => void;
}

/**
 * The handler of a socket's bytes: calls `message` with each complete message (its fragments
 * joined) and skips ping and pong. Reading ends, and later bytes are ignored, with `closed` on a
 * close frame and with `failed` on a frame or a message above `MAX_BYTES` and on a message in
 * more than `MAX_FRAGMENTS` frames.
 */
function frameReader({ message, ended }: Reading) {
  let pending: Buffer = Buffer.alloc(0);
  let parts: Buffer[] = [];
  let held = 0;
  let done = false;
  /** Takes one frame; false once the message it belongs to holds too much. */
  const take = (frame: Frame): boolean => {
    if (frame.opcode >= CONTROL) return true;
    parts.push(frame.payload);
    held += frame.payload.length;
    if (held > MAX_BYTES || parts.length > MAX_FRAGMENTS) return false;
    if (!frame.final) return true;
    message(Buffer.concat(parts).toString());
    parts = [];
    held = 0;
    return true;
  };
  /** Handles the frame at the start of `pending`: more may follow, bytes are missing, or the end. */
  const advance = (): SocketEnd | "more" | "wait" => {
    const step = nextFrame(pending);
    if (step === "incomplete") return "wait";
    if (step === "oversized") return "failed";
    pending = pending.subarray(step.frame.size);
    if (step.frame.opcode === CLOSE) return "closed";
    return take(step.frame) ? "more" : "failed";
  };
  return (chunk: Buffer): void => {
    if (done) return;
    pending = Buffer.concat([pending, chunk]);
    let state = advance();
    while (state === "more") state = advance();
    if (state === "wait") return;
    done = true;
    ended(state);
  };
}

/** What a socket opened by `openSocket` reports. */
export interface SocketEvents {
  /** The server accepted the upgrade; `send` writes one text message below 126 bytes. */
  readonly opened: (send: (text: string) => void) => void;
  readonly message: (text: string) => void;
  /**
   * Nothing more will come. `failed`: the upgrade was refused, the connection failed before it
   * opened, or the peer sent more than `MAX_BYTES` in one message. `closed`: after it had opened,
   * a close frame came or the connection ended.
   */
  readonly ended: (end: SocketEnd) => void;
}

/**
 * Opens the WebSocket at `socketUrl` (`ws:`) and reports through `events`; `signal` aborts the
 * handshake. Returns the function that drops the connection at once, without a close handshake.
 */
export function openSocket(
  socketUrl: string,
  signal: AbortSignal,
  events: SocketEvents,
): () => void {
  const url = new URL(socketUrl);
  url.protocol = "http:";
  const key = randomBytes(16).toString("base64");
  const accept = createHash("sha1").update(`${key}${WEBSOCKET_GUID}`).digest("base64");
  const headers = {
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Key": key,
    "Sec-WebSocket-Version": "13",
  };
  const upgrade = request(url, { agent: false, headers, signal });
  const live: { socket?: Duplex; open: boolean } = { open: false };
  const gone = (): void => {
    events.ended(live.open ? "closed" : "failed");
  };
  upgrade.on("upgrade", (response, socket, head) => {
    live.socket = socket;
    socket.on("error", gone);
    socket.on("close", gone);
    if (response.headers["sec-websocket-accept"] !== accept) {
      socket.destroy();
      return;
    }
    const read = frameReader({
      message: events.message,
      ended: (end) => {
        events.ended(end);
        socket.destroy();
      },
    });
    socket.on("data", read);
    live.open = true;
    events.opened((text) => socket.write(textFrame(text)));
    read(head);
  });
  upgrade.on("response", (response) => {
    response.resume();
    gone();
  });
  upgrade.on("error", gone);
  upgrade.end();
  return () => {
    upgrade.destroy();
    live.socket?.destroy();
  };
}
