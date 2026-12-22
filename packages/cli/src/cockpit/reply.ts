import type { IncomingMessage, ServerResponse } from "node:http";
import { SERVED_CSP } from "@aletha/core";

// The HTTP half of the running cockpit: what every response says, how a form is read, and a part of
// a video. No route and no rule lives here.

/** What a route answers. */
export interface Reply {
  readonly status: number;
  readonly type: string;
  readonly body: string | Uint8Array;
  readonly headers?: Readonly<Record<string, string>>;
}

/** Bytes of a form; the longest one holds one sentence. */
const FORM_MAX = 16 * 1024;

const HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": SERVED_CSP,
  "cache-control": "no-store",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  // `no-referrer` would turn the `Origin` of the cockpit's own forms into `null`.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

export const page = (body: string, status = 200): Reply => ({
  status,
  type: "text/html; charset=utf-8",
  body,
});

/** A refusal before there is a session, or of what no page of the cockpit asks for. */
export const refusal = (status: number, line: string): Reply => ({
  status,
  type: "text/plain; charset=utf-8",
  body: `aletha cockpit: ${line}\n`,
});

export const redirect = (location: string, headers: Reply["headers"] = {}): Reply => ({
  status: 303,
  type: "text/plain; charset=utf-8",
  body: "",
  headers: { ...headers, location },
});

/**
 * The first and the last byte a `Range` header asks for of `size` bytes; null for all of them, which
 * a server may always send: for a range from the end, several ranges, or one out of reach.
 */
function rangeOf(header: string | undefined, size: number): readonly [number, number] | null {
  const [, first, last = ""] = /^bytes=(\d+)-(\d*)$/.exec(header ?? "") ?? [];
  if (first === undefined) return null;
  const start = Number(first);
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return start <= end ? [start, end] : null;
}

/** `bytes` as `type`, whole or the part `request` asks for: a browser seeks in a video by parts. */
export function media(request: IncomingMessage, type: string, bytes: Uint8Array): Reply {
  const range = rangeOf(request.headers.range, bytes.length);
  const headers = { "accept-ranges": "bytes" };
  if (range === null) return { status: 200, type, body: bytes, headers };
  const [start, end] = range;
  const part = `bytes ${String(start)}-${String(end)}/${String(bytes.length)}`;
  return {
    status: 206,
    type,
    body: bytes.subarray(start, end + 1),
    headers: { ...headers, "content-range": part },
  };
}

export function send(response: ServerResponse, { status, type, body, headers = {} }: Reply): void {
  response.writeHead(status, {
    ...HEADERS,
    ...headers,
    "content-type": type,
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

/** The fields of the form `request` carries; null when it carries another body or too long a one. */
export async function formOf(request: IncomingMessage): Promise<URLSearchParams | null> {
  const type = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  // A browser names the length of a form, and Node reads no further than that.
  const length = Number(request.headers["content-length"] ?? Number.NaN);
  if (type !== "application/x-www-form-urlencoded" || !(length <= FORM_MAX)) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}
