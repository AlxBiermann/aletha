import * as http from "node:http";
import * as https from "node:https";
import type { Provider } from "./systemone.ts";

// Node fetch's per-request dispatcher protocol. Never inherit a global dispatcher: it may
// proxy even numeric loopback (including when there is no proxy in the current environment).
interface Handler {
  onConnect(abort: (error?: Error) => void): void;
  onHeaders(status: number, headers: Buffer[], resume: () => void, message: string): void;
  onData(chunk: Buffer): boolean;
  onComplete(): void;
  onError(error: Error): void;
}

function receive(response: http.IncomingMessage, handler: Handler): void {
  response.on("error", (error) => {
    handler.onError(error);
  });
  // Fetch only creates a body for a final status. Never call onData/onComplete without one.
  const status = response.statusCode;
  if (!status || status < 200 || status > 599) {
    response.destroy();
    handler.onError(new Error("invalid final HTTP status"));
    return;
  }
  // No response headers are needed: in particular, never pass Location or cookies on.
  handler.onHeaders(status, [], () => response.resume(), "");
  response.on("data", (chunk: Buffer) => {
    if (!handler.onData(chunk)) response.pause();
  });
  response.on("end", () => {
    handler.onComplete();
  });
}

function direct(url: URL, body: Uint8Array) {
  return {
    dispatch(_options: unknown, handler: Handler) {
      const client = url.protocol === "https:" ? https : http;
      const request = client.request(url, {
        agent: new client.Agent(),
        method: "POST",
        headers: { "Content-Type": "application/json" },
        rejectUnauthorized: true,
      });
      request.on("error", (error) => {
        handler.onError(error);
      });
      request.on("response", (response) => {
        receive(response, handler);
      });
      request.on("upgrade", (_response, socket) => {
        socket.destroy();
        handler.onError(new Error("unexpected protocol upgrade"));
      });
      handler.onConnect((error) => request.destroy(error));
      request.end(body);
      return true;
    },
  };
}

export const local: Provider = (config) => {
  if (config.provider !== "local") return undefined;
  const { protocol, hostname, port } = new URL(config.baseUrl);
  const ip = hostname === "localhost" ? "127.0.0.1" : hostname;
  if (ip !== "127.0.0.1" && ip !== "[::1]") return undefined;
  const url = new URL(`${protocol}//${ip}/v1/systemone`);
  url.port = port;
  return { url: url.href, direct: (body) => direct(url, body) };
};
