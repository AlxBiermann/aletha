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

/** Status and body of `GET <url>`; rejects when nothing answers or `signal` aborts. */
export function httpGet(
  url: string,
  signal: AbortSignal,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const get = request(url, { agent: false, signal }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", reject);
      response.on("close", () => {
        reject(new Error("the connection closed before the answer was complete"));
      });
      response.on("end", () => {
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() });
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

/** The first server frame in `buffer`, or null while it is incomplete. */
function readFrame(buffer: Buffer): Frame | null {
  if (buffer.length < 2) return null;
  const short = buffer.readUInt8(1) & 0x7f;
  const header = short === 126 ? 4 : short === 127 ? 10 : 2;
  if (buffer.length < header) return null;
  const size = header + payloadLength(buffer, short);
  if (buffer.length < size) return null;
  const first = buffer.readUInt8(0);
  return {
    final: (first & 0x80) !== 0,
    opcode: first & 0x0f,
    payload: buffer.subarray(header, size),
    size,
  };
}
/**
 * The handler of a socket's bytes: calls `message` with each complete message (its fragments
 * joined) and `closed` on a close frame; other control frames are skipped.
 */
function frameReader(message: (text: string) => void, closed: () => void) {
  let pending: Buffer = Buffer.alloc(0);
  let parts: Buffer[] = [];
  return (chunk: Buffer): void => {
    pending = Buffer.concat([pending, chunk]);
    for (let frame = readFrame(pending); frame !== null; frame = readFrame(pending)) {
      pending = pending.subarray(frame.size);
      if (frame.opcode === CLOSE) closed();
      if (frame.opcode >= CONTROL) continue;
      parts.push(frame.payload);
      if (!frame.final) continue;
      message(Buffer.concat(parts).toString());
      parts = [];
    }
  };
}

/** What a socket opened by `openSocket` reports. */
export interface SocketEvents {
  /** The server accepted the upgrade; `send` writes one text message below 126 bytes. */
  readonly opened: (send: (text: string) => void) => void;
  readonly message: (text: string) => void;
  /** Nothing more will come: a refused upgrade, a close frame, a failed or dropped connection. */
  readonly ended: () => void;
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
  const live: { socket?: Duplex } = {};
  upgrade.on("upgrade", (response, socket, head) => {
    live.socket = socket;
    socket.on("error", events.ended);
    socket.on("close", events.ended);
    if (response.headers["sec-websocket-accept"] !== accept) {
      socket.destroy();
      return;
    }
    const read = frameReader(events.message, () => socket.destroy());
    socket.on("data", read);
    events.opened((text) => socket.write(textFrame(text)));
    read(head);
  });
  upgrade.on("response", (response) => {
    response.resume();
    events.ended();
  });
  upgrade.on("error", events.ended);
  upgrade.end();
  return () => {
    upgrade.destroy();
    live.socket?.destroy();
  };
}
