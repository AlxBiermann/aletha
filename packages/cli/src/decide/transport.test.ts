import { once } from "node:events";
import { createServer, setGlobalProxyFromEnv, type RequestListener, type Server } from "node:http";
import { scheduler } from "node:timers/promises";
import { initialPolicy, type Policy } from "@aletha/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decide } from "./index.ts";

const policy = initialPolicy({ repo: "private/repo-marker" });
const hosted: Policy = { ...policy, decisionModel: { provider: "typesafe", model: "jev-1.14.0" } };
const env = { TYPESAFE_API_KEY: "synthetic-key-marker" };
const request = { state: "private-state-marker", questions: { check: { type: "noul" } } } as const;
const reply = {
  model: "answered",
  answers: { check: { type: "noul", noul: 0.9 } },
  usage: { input_tokens: 11, output_tokens: 4 },
};
const success = { model: reply.model, answers: reply.answers, inputTokens: 11 };
const local = (baseUrl: string): Policy => ({
  ...policy,
  decisionModel: { provider: "local", model: "local", baseUrl },
});

const servers = new Set<Server>();
async function listen(handler: RequestListener | Server) {
  const server = typeof handler === "function" ? createServer(handler) : handler;
  servers.add(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  return `http://127.0.0.1:${String(address.port)}`;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers) {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  servers.clear();
});

describe("destination boundary", () => {
  it("posts directly to a real keyless listener even with hosted access", async () => {
    const calls: unknown[] = [];
    const url = await listen((req, res) => {
      let body = "";
      req.setEncoding("utf8").on("data", (part: string) => {
        body += part;
      });
      req.on("end", () => {
        calls.push({
          path: req.url,
          method: req.method,
          headers: req.headers,
          body: JSON.parse(body) as unknown,
        });
        res.end(JSON.stringify(reply));
      });
    });
    await expect(decide(local(url), env, request)).resolves.toEqual(success);
    expect(calls).toEqual([
      {
        path: "/v1/systemone",
        method: "POST",
        headers: expect.objectContaining({ "content-type": "application/json" }) as unknown,
        body: { model: "local", ...request },
      },
    ]);
    expect(JSON.stringify(calls)).not.toMatch(/authorization|cookie|synthetic-key-marker/i);
  });

  it.each([
    ["http://localhost:3000/", "http://127.0.0.1:3000"],
    ["https://localhost", "https://127.0.0.1"],
    ["https://[::1]:444", "https://[::1]:444"],
  ] as const)("pins %s before handing it to fetch", async (base, expected) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(reply));
    await expect(decide(local(base), env, request, fetcher)).resolves.toEqual(success);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `${expected}/v1/systemone`,
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("bypasses an active ambient proxy even for localhost", async () => {
    const seen: string[] = [];
    const trap = createServer((req, res) => {
      seen.push(`${req.method ?? ""} ${req.url ?? ""}`);
      res.writeHead(403).end();
    });
    trap.on("connect", (req, socket) => {
      seen.push(`CONNECT ${req.url ?? ""}`);
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    });
    const proxy = await listen(trap);
    const url = await listen((_req, res) => {
      res.end(JSON.stringify(reply));
    });
    const restore = setGlobalProxyFromEnv({ HTTP_PROXY: proxy, NO_PROXY: "" });
    try {
      // A harmless control proves the proxy is live rather than trusting environment settings.
      await fetch(`${url}/control`).then(
        (response) => response.body?.cancel(),
        () => undefined,
      );
      expect(seen).toHaveLength(1);
      expect([`GET ${url}/control`, `CONNECT ${new URL(url).host}`]).toContain(seen[0]);
      seen.length = 0;
      await expect(
        decide(local(url.replace("127.0.0.1", "localhost")), env, request),
      ).resolves.toEqual(success);
      expect(seen).toEqual([]);
    } finally {
      restore();
    }
  });

  it.each([302, 307, 308])("never follows a %i to a second listener", async (status) => {
    const trap = vi.fn<RequestListener>((_req, res) => {
      res.end();
    });
    const location = await listen(trap);
    const redirect = vi.fn<RequestListener>((_req, res) => {
      res.writeHead(status, { location }).end();
    });
    const url = await listen(redirect);
    await expect(decide(local(url), env, request)).resolves.toEqual({
      skipped: `HTTP ${String(status)}`,
    });
    expect(redirect).toHaveBeenCalledOnce();
    expect(trap).not.toHaveBeenCalled();
  });

  it.each([300, 301, 302, 303, 304, 307, 308, 399])(
    "treats hosted %i as terminal, even same-origin",
    async (status) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(null, {
          status,
          headers: { Location: "https://api.typesafe.ai/elsewhere" },
        }),
      );
      await expect(decide(hosted, env, request, fetcher)).resolves.toEqual({
        skipped: `HTTP ${String(status)}`,
      });
      expect(fetcher).toHaveBeenCalledExactlyOnceWith(
        "https://api.typesafe.ai/v1/systemone",
        expect.objectContaining({ redirect: "manual" }),
      );
    },
  );
});

// A virtual clock for the scheduler, not a sleep. Release only deadlines now due, then
// yield to the promise continuations that can enqueue the next attempt and backoff.
function clock() {
  let now = 0;
  const pending = new Map<number, () => void>();
  vi.spyOn(scheduler, "wait").mockImplementation(
    (ms, { signal } = {}) =>
      new Promise<void>((resolve, reject) => {
        const due = now + ms;
        pending.set(due, resolve);
        signal?.addEventListener(
          "abort",
          () => {
            pending.delete(due);
            reject(new Error("cancelled"));
          },
          { once: true },
        );
      }),
  );
  return async (ms: number) => {
    await scheduler.yield();
    now += ms;
    for (const [due, resolve] of pending) {
      if (due <= now) {
        pending.delete(due);
        resolve();
      }
    }
    await scheduler.yield();
  };
}

describe("retry and timeout", () => {
  describe.each([429, 529])("HTTP %i", (status) => {
    it("backs off before recovering, without loosening redirect or auth rules", async () => {
      const advance = clock();
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status }))
        .mockResolvedValue(Response.json(reply));
      const result = decide(hosted, env, request, fetcher);
      await advance(999);
      expect(fetcher).toHaveBeenCalledOnce();
      await advance(1);
      await expect(result).resolves.toEqual(success);
      expect(fetcher).toHaveBeenCalledTimes(2);
      for (const [url, init] of fetcher.mock.calls) {
        expect(url).toBe("https://api.typesafe.ai/v1/systemone");
        expect(init?.redirect).toBe("manual");
        expect(init?.headers).toEqual({
          Authorization: `Bearer ${env.TYPESAFE_API_KEY}`,
          "Content-Type": "application/json",
        });
      }
    });

    it("stops at three attempts and reports the final status", async () => {
      const advance = clock();
      const fetcher = vi
        .fn<typeof fetch>()
        .mockImplementation(() => Promise.resolve(new Response(null, { status })));
      const result = decide(hosted, env, request, fetcher);
      await advance(1000);
      await advance(1999);
      expect(fetcher).toHaveBeenCalledTimes(2);
      await advance(1);
      await expect(result).resolves.toEqual({ skipped: `HTTP ${String(status)}` });
      expect(fetcher).toHaveBeenCalledTimes(3);
    });
  });

  it("does not let native fetch replay a POST on HTTP 421", async () => {
    let calls = 0;
    const url = await listen((_req, res) => {
      calls++;
      if (calls === 1) res.writeHead(421).end();
      else res.end(JSON.stringify(reply));
    });
    await expect(decide(local(url), env, request)).resolves.toEqual({ skipped: "HTTP 421" });
    expect(calls).toBe(1);
  });

  it.each([401, 500])("does not retry HTTP %i", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));
    await expect(decide(hosted, env, request, fetcher)).resolves.toEqual({
      skipped: `HTTP ${String(status)}`,
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(["request", "body"])("aborts a stalled %s after exactly ten seconds", async (phase) => {
    const advance = clock();
    const response = new Response();
    const read = vi.spyOn(response, "json").mockReturnValue(new Promise(() => undefined));
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValue(phase === "body" ? Promise.resolve(response) : new Promise(() => undefined));
    const settled = vi.fn();
    const result = decide(hosted, env, request, fetcher).then(settled);
    await advance(9999);
    expect(settled).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(phase === "body" ? 1 : 0);
    await advance(1);
    await result;
    expect(settled).toHaveBeenCalledExactlyOnceWith({ skipped: "timeout" });
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("counts backoff against the original deadline", async () => {
    const advance = clock();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockReturnValue(new Promise(() => undefined));
    const result = decide(hosted, env, request, fetcher);
    await advance(1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await advance(9000);
    await expect(result).resolves.toEqual({ skipped: "timeout" });
  });
});

describe("safe failure", () => {
  const echo = `${env.TYPESAFE_API_KEY} ${request.state} https://private.invalid/marker`;
  it.each(["101 Switching Protocols", "099 Invalid", "600 Invalid"])(
    "rejects an invalid final status %s on loopback",
    async (status) => {
      const url = await listen((_req, res) => {
        res.socket?.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 3\r\n\r\nbad`);
      });
      await expect(decide(local(url), env, request)).resolves.toEqual({ skipped: "network error" });
    },
  );

  it.each([`Bearer ${env.TYPESAFE_API_KEY}`, request.state])(
    "discards a successful reply echoing private data in its model: %s",
    async (model) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ ...reply, model: `echo: ${model}` }));
      await expect(decide(hosted, env, request, fetcher)).resolves.toEqual({
        skipped: "invalid response",
      });
    },
  );

  it.each([
    ["network error", () => Promise.reject(new Error(echo))],
    ["invalid JSON", () => Promise.resolve(new Response(echo))],
    [
      "body read failed",
      () =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new Error(echo));
              },
            }),
          ),
        ),
    ],
    [
      "HTTP 403",
      () =>
        Promise.resolve(
          new Response(echo, { status: 403, statusText: echo, headers: { "X-Error": echo } }),
        ),
    ],
    [
      "invalid response",
      () =>
        Promise.resolve(
          Response.json({ ...reply, answers: { ...reply.answers, unexpected: echo } }),
        ),
    ],
  ] as const)("resolves to only a sanitized category: %s", async (skipped, fail) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(fail);
    await expect(decide(hosted, env, request, fetcher)).resolves.toStrictEqual({ skipped });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
