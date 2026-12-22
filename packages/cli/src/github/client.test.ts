import { GithubResponseError } from "@aletha/core";
import { describe, expect, it } from "vitest";
import {
  CallBudgetSpent,
  GithubApi,
  GithubFailure,
  RateLimited,
  TransientFailure,
  githubToken,
} from "./index.ts";
import type { FetchFn, GithubCaller } from "./index.ts";

const CALLER: GithubCaller = {
  command: "probe fetch",
  userAgent: "aletha-probe",
  access: "the token needs read access to Pull requests",
};
const BASE = "https://api.example.test";

/** A stub `fetch` answering with `answer`, recording every request it gets. */
function stub(answer: (url: URL) => Response) {
  const seen: { url: URL; init: RequestInit }[] = [];
  const fetch: FetchFn = (url, init) => {
    seen.push({ url, init });
    return Promise.resolve(answer(url));
  };
  return { seen, fetch };
}

function client(fetch: FetchFn): GithubApi {
  return new GithubApi({ ...CALLER, base: BASE, token: "tok-1", fetch, now: () => 0 });
}

/** The lines of the `GithubFailure` `promise` rejects with. */
async function failure(promise: Promise<unknown>): Promise<readonly string[]> {
  const error: unknown = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof GithubFailure)) throw new Error(`no GithubFailure: ${String(error)}`);
  return error.lines;
}

const parse = (json: unknown) => json;

describe("githubToken", () => {
  it("takes GITHUB_TOKEN, else GH_TOKEN; a blank variable counts as unset", () => {
    expect(githubToken({ GITHUB_TOKEN: "a", GH_TOKEN: "b" }, CALLER)).toBe("a");
    expect(githubToken({ GITHUB_TOKEN: " ", GH_TOKEN: "b" }, CALLER)).toBe("b");
  });

  it("refuses without a token, naming both variables and the caller's access", () => {
    expect(() => githubToken({ GH_TOKEN: "" }, CALLER)).toThrow(
      expect.objectContaining({
        lines: [
          "probe fetch: no token: set GITHUB_TOKEN or GH_TOKEN in the environment; this command never creates or looks one up",
          "probe fetch: the token needs read access to Pull requests",
        ],
      }),
    );
  });
});

describe("GithubApi", () => {
  it("sends the caller's user agent and the token, with manual redirects", async () => {
    const { seen, fetch } = stub(() => new Response("{}"));
    const api = client(fetch);
    await api.get(api.url("/x"), parse);
    const [request] = seen;
    expect(request?.init.redirect).toBe("manual");
    expect(request?.init.headers).toMatchObject({
      authorization: "Bearer tok-1",
      "user-agent": "aletha-probe",
    });
  });

  it("names the caller and its access on 401", async () => {
    const { fetch } = stub(() => new Response('{"message":"Bad credentials"}', { status: 401 }));
    const api = client(fetch);
    expect(await failure(api.get(api.url("/x"), parse))).toEqual([
      "probe fetch: GET /x: 401 Bad credentials",
      "probe fetch: the token needs read access to Pull requests",
    ]);
  });

  it("refuses a redirect to another origin before anything is sent there", async () => {
    const elsewhere = { status: 302, headers: { location: "https://elsewhere.test/x" } };
    const { seen, fetch } = stub(() => new Response(null, elsewhere));
    const api = client(fetch);
    expect(await failure(api.get(api.url("/x"), parse))).toEqual([
      "probe fetch: GET /x: 302 redirect to another host (https://elsewhere.test) refused; the token is only sent to the --api-url host",
    ]);
    expect(seen.map(({ url }) => url.origin)).toEqual([BASE]);
  });

  it("follows at most 3 same-origin redirects of a GET and none of a POST", async () => {
    const again = { status: 302, headers: { location: `${BASE}/x` } };
    const { seen, fetch } = stub(() => new Response(null, again));
    const api = client(fetch);
    const refused = (method: string) =>
      `probe fetch: ${method} /x: 302 redirect not followed (a POST, PATCH or PUT, or more than 3 in a row)`;
    expect(await failure(api.get(api.url("/x"), parse))).toEqual([refused("GET")]);
    expect(seen.length).toBe(4);
    expect(await failure(api.graphql(api.url("/x"), {}, parse))).toEqual([refused("POST")]);
    expect([seen.length, api.calls]).toEqual([5, 5]);
  });

  it("refuses a next page on another origin", async () => {
    const link = { link: '<https://elsewhere.test/x?page=2>; rel="next"' };
    const { fetch } = stub(() => new Response("[]", { headers: link }));
    const api = client(fetch);
    expect(await failure(api.get(api.url("/x"), parse))).toEqual([
      "probe fetch: GET /x: 200 next page on another host (https://elsewhere.test) refused; the token is only sent to the --api-url host",
    ]);
  });

  it("stops at a rate limit after one call, without retrying", async () => {
    const limited = { status: 429, headers: { "retry-after": "60" } };
    const { seen, fetch } = stub(() => new Response("{}", limited));
    const api = client(fetch);
    const error: unknown = await api.get(api.url("/x"), parse).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(RateLimited);
    expect((error as RateLimited).resetAt).toBe("1970-01-01T00:01:00.000Z");
    expect([seen.length, api.calls]).toEqual([1, 1]);
  });

  it("sends no request beyond maxCalls, a GraphQL POST neither: CallBudgetSpent, a RateLimited without reset", async () => {
    const { seen, fetch } = stub(() => new Response("{}"));
    const api = new GithubApi({
      ...CALLER,
      base: BASE,
      token: "t",
      fetch,
      now: () => 0,
      maxCalls: 2,
    });
    await api.get(api.url("/a"), parse);
    await api.get(api.url("/b"), parse);
    const error: unknown = await api
      .graphql(new URL(`${BASE}/graphql`), {}, parse)
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(CallBudgetSpent);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error).toMatchObject({ call: "POST /graphql", resetAt: null, maxCalls: 2 });
    expect([seen.length, api.calls]).toEqual([2, 2]);
  });

  it("names the caller once, then each issue indented, when a response lacks fields", async () => {
    const { fetch } = stub(() => new Response("{}"));
    const api = client(fetch);
    const missing = () => {
      throw new GithubResponseError(["workflow_runs: required"]);
    };
    expect(await failure(api.get(api.url("/x"), missing))).toEqual([
      "probe fetch: GET /x: the response lacks the expected fields:",
      "  workflow_runs: required",
    ]);
  });
});

describe("GithubApi retries", () => {
  /** A client that retries, with a `wait` that records each wait and returns at once. */
  function retrying(fetch: FetchFn, maxCalls?: number) {
    const waits: number[] = [];
    const wait = (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    };
    const budget = maxCalls === undefined ? {} : { maxCalls };
    const api = new GithubApi({
      ...CALLER,
      base: BASE,
      token: "t",
      fetch,
      now: () => 0,
      wait,
      ...budget,
    });
    return { api, waits };
  }

  /** Answers from `answers` in order, the last one again once they are used up. */
  function inTurn(...answers: (() => Response)[]) {
    let at = 0;
    return stub(() => {
      const answer = answers[Math.min(at, answers.length - 1)];
      at += 1;
      if (answer === undefined) throw new Error("no answer given");
      return answer();
    });
  }

  const bad = (status: number) => () => new Response('{"message":"Server Error"}', { status });
  const ok = () => new Response('{"ok":true}');

  it("retries a 5xx of a GET and of a GraphQL query after the injected waits", async () => {
    const { seen, fetch } = inTurn(bad(502), bad(503), ok);
    const { api, waits } = retrying(fetch);
    expect((await api.get(api.url("/x"), parse)).value).toEqual({ ok: true });
    expect([seen.length, api.calls, waits]).toEqual([3, 3, [1000, 2000]]);
    const graphql = retrying(inTurn(bad(500), ok).fetch);
    expect(await graphql.api.graphql(new URL(`${BASE}/graphql`), {}, parse)).toEqual({ ok: true });
    expect(graphql.waits).toEqual([1000]);
  });

  it("gives up after three tries: a TransientFailure naming the call, the status and the tries", async () => {
    const { seen, fetch } = inTurn(bad(502));
    const { api, waits } = retrying(fetch);
    const error: unknown = await api.get(api.url("/x"), parse).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(TransientFailure);
    expect(error).toMatchObject({
      call: "GET /x",
      lines: ["probe fetch: GET /x: 502 Server Error after 3 tries"],
    });
    expect([seen.length, waits]).toEqual([3, [1000, 2000]]);
  });

  it("retries a request without an answer", async () => {
    let tries = 0;
    const fetch: FetchFn = () => {
      tries += 1;
      if (tries < 3)
        return Promise.reject(new TypeError("fetch failed", { cause: new Error("ECONNRESET") }));
      return Promise.resolve(ok());
    };
    const { api, waits } = retrying(fetch);
    expect((await api.get(api.url("/x"), parse)).value).toEqual({ ok: true });
    expect([tries, waits]).toEqual([3, [1000, 2000]]);
    const gone = retrying(() =>
      Promise.reject(new TypeError("fetch failed", { cause: new Error("ECONNRESET") })),
    );
    expect(await failure(gone.api.get(gone.api.url("/x"), parse))).toEqual([
      "probe fetch: GET /x: no response: ECONNRESET after 3 tries",
    ]);
  });

  it.each([401, 403, 404, 422])(
    "never retries a %i: one try, no wait, not transient",
    async (status) => {
      const { seen, fetch } = inTurn(() => new Response('{"message":"no"}', { status }));
      const { api, waits } = retrying(fetch);
      const error: unknown = await api.get(api.url("/x"), parse).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(GithubFailure);
      expect(error).not.toBeInstanceOf(TransientFailure);
      expect([seen.length, waits]).toEqual([1, []]);
    },
  );

  it("gives each try of a retried call its own deadline signal; a POST and a client without a wait get none", async () => {
    const { seen, fetch } = inTurn(bad(502), ok);
    const { api } = retrying(fetch);
    await api.get(api.url("/x"), parse);
    await api.post(api.url("/y"), {}, parse);
    const signals = seen.map(({ init }) => init.signal);
    expect(signals.slice(0, 2).every((signal) => signal instanceof AbortSignal)).toBe(true);
    expect(signals[0]).not.toBe(signals[1]);
    expect(signals[2]).toBeUndefined();
    const plain = stub(ok);
    const api2 = client(plain.fetch);
    await api2.get(api2.url("/x"), parse);
    expect(plain.seen[0]?.init.signal).toBeUndefined();
  });

  it("never retries a rate limit, a REST POST, or anything without a wait", async () => {
    const limited = retrying(inTurn(() => new Response("{}", { status: 429 })).fetch);
    const error: unknown = await limited.api
      .get(limited.api.url("/x"), parse)
      .catch((r: unknown) => r);
    expect([error instanceof RateLimited, limited.api.calls, limited.waits]).toEqual([true, 1, []]);
    const post = retrying(inTurn(bad(502)).fetch);
    expect(await failure(post.api.post(post.api.url("/x"), {}, parse))).toEqual([
      "probe fetch: POST /x: 502 Server Error",
    ]);
    expect([post.api.calls, post.waits]).toEqual([1, []]);
    const plain = client(inTurn(bad(502)).fetch);
    expect(await failure(plain.get(plain.url("/x"), parse))).toEqual([
      "probe fetch: GET /x: 502 Server Error",
    ]);
    expect(plain.calls).toBe(1);
  });

  it("makes at most 10 retries per client, then fails at the first try: at most 15 s of waits", async () => {
    const { seen, fetch } = inTurn(bad(502));
    const { api, waits } = retrying(fetch);
    expect([api.canRetry, client(fetch).canRetry]).toEqual([true, false]);
    for (let k = 0; k < 6; k += 1) {
      await expect(api.get(api.url("/x"), parse)).rejects.toBeInstanceOf(TransientFailure);
    }
    expect(seen.length).toBe(5 * 3 + 1);
    expect(waits).toEqual(Array<number[]>(5).fill([1000, 2000]).flat());
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(15_000);
    expect(api.canRetry).toBe(false);
  });

  it("takes a 2xx or 5xx body its try's deadline cut short as no answer: a TransientFailure, not sent again, one retry used up; a 403 stays a refusal", async () => {
    const cut = (status: number) => () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(
              new DOMException("The operation was aborted due to timeout", "TimeoutError"),
            );
          },
        }),
        { status },
      );
    const { seen, fetch } = inTurn(cut(200));
    const { api, waits } = retrying(fetch);
    const error: unknown = await api.get(api.url("/x"), parse).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(TransientFailure);
    expect(error).toMatchObject({
      lines: [
        "probe fetch: GET /x: 200 the response ended early: The operation was aborted due to timeout",
      ],
    });
    expect([seen.length, waits]).toEqual([1, []]);
    for (let k = 1; k < 10; k += 1) await api.get(api.url("/x"), parse).catch(() => undefined);
    expect(api.canRetry).toBe(false);
    const denied = retrying(inTurn(cut(403)).fetch);
    const refusal: unknown = await denied.api
      .get(denied.api.url("/x"), parse)
      .catch((reason: unknown) => reason);
    expect(refusal).toBeInstanceOf(GithubFailure);
    expect(refusal).not.toBeInstanceOf(TransientFailure);
    expect(refusal).toMatchObject({
      lines: [
        "probe fetch: GET /x: 403 the response ended early: The operation was aborted due to timeout",
        "probe fetch: the token needs read access to Pull requests",
      ],
    });
    expect(denied.api.canRetry).toBe(true);
  });

  it("counts every retry against maxCalls and sends none beyond it, without waiting for it", async () => {
    const { seen, fetch } = inTurn(bad(502));
    const { api, waits } = retrying(fetch, 2);
    const error: unknown = await api.get(api.url("/x"), parse).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(CallBudgetSpent);
    expect([seen.length, api.calls, waits]).toEqual([2, 2, [1000]]);
  });
});

describe("GithubApi.patch", () => {
  it.each([307, 503, 0])("never redirects or retries a write (status %i)", async (status) => {
    const { seen, fetch } = stub(() => {
      if (status === 0) throw new Error("offline");
      return new Response("{}", { status, headers: { location: `${BASE}/moved` } });
    });
    const api = new GithubApi({
      ...CALLER,
      base: BASE,
      token: "tok-1",
      fetch,
      now: () => 0,
      wait: () => Promise.resolve(),
    });
    const lines = await failure(api.patch(api.url("/x"), { body: "replacement" }, parse));
    expect(lines[0]).toContain(`PATCH /x: ${status === 0 ? "no response" : String(status)}`);
    expect(seen.map(({ init }) => [init.method, init.body, init.redirect])).toEqual([
      ["PATCH", '{"body":"replacement"}', "manual"],
    ]);
  });
});

describe("GithubApi.put", () => {
  it.each([
    [307, null],
    [409, 409],
    [503, null],
    [0, null],
  ])("sends a write once and tells a refusal's status (status %i)", async (status, told) => {
    const { seen, fetch } = stub(() => {
      if (status === 0) throw new Error("offline");
      return new Response("{}", { status, headers: { location: `${BASE}/moved` } });
    });
    const wait = () => Promise.resolve();
    const api = new GithubApi({ ...CALLER, base: BASE, token: "t", fetch, now: () => 0, wait });
    const error: unknown = await api
      .put(api.url("/x"), { sha: "a" }, parse)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GithubFailure);
    expect(error).toMatchObject({ status: told });
    expect(error instanceof TransientFailure).toBe(status === 503 || status === 0);
    expect(seen.map(({ init }) => [init.method, init.body, init.redirect])).toEqual([
      ["PUT", '{"sha":"a"}', "manual"],
    ]);
  });
});

describe("GithubApi.post", () => {
  it("sends the body as JSON with the token to the base's host and maps the answer", async () => {
    const { seen, fetch } = stub(() => new Response('{"id":7}', { status: 201 }));
    const api = client(fetch);
    expect(await api.post(api.url("/repos/a/b/check-runs"), { name: "n" }, parse)).toEqual({
      id: 7,
    });
    const [request] = seen;
    expect([request?.url.href, request?.init.method, request?.init.body]).toEqual([
      `${BASE}/repos/a/b/check-runs`,
      "POST",
      '{"name":"n"}',
    ]);
    expect(request?.init.redirect).toBe("manual");
    expect(request?.init.headers).toMatchObject({
      authorization: "Bearer tok-1",
      "content-type": "application/json",
    });
    expect([seen.length, api.calls]).toEqual([1, 1]);
  });

  it("refuses a redirect, to another host or the same, and sends nothing a second time", async () => {
    for (const [location, message] of [
      [
        "https://elsewhere.test/x",
        "redirect to another host (https://elsewhere.test) refused; the token is only sent to the --api-url host",
      ],
      [`${BASE}/y`, "redirect not followed (a POST, PATCH or PUT, or more than 3 in a row)"],
    ] as const) {
      const { seen, fetch } = stub(
        () => new Response(null, { status: 307, headers: { location } }),
      );
      const api = client(fetch);
      expect(await failure(api.post(api.url("/x"), {}, parse))).toEqual([
        `probe fetch: POST /x: 307 ${message}`,
      ]);
      expect(seen.map(({ url }) => url.href)).toEqual([`${BASE}/x`]);
    }
  });

  it("reports a rate limit with its reset after one call, without retrying", async () => {
    const limited = {
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "120" },
    };
    const { seen, fetch } = stub(() => new Response('{"message":"limit"}', limited));
    const api = client(fetch);
    const error: unknown = await api
      .post(api.url("/x"), {}, parse)
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error).toMatchObject({ call: "POST /x: 403", resetAt: "1970-01-01T00:02:00.000Z" });
    expect([seen.length, api.calls]).toEqual([1, 1]);
  });

  it("names the caller's access when the token may not write, and an answer that is not JSON", async () => {
    const denied = stub(
      () => new Response('{"message":"Resource not accessible"}', { status: 403 }),
    );
    const api = client(denied.fetch);
    expect(await failure(api.post(api.url("/x"), {}, parse))).toEqual([
      "probe fetch: POST /x: 403 Resource not accessible",
      "probe fetch: the token needs read access to Pull requests",
    ]);
    const page = client(stub(() => new Response("<html>", { status: 201 })).fetch);
    expect(await failure(page.post(page.url("/x"), {}, parse))).toEqual([
      "probe fetch: POST /x: 201 the response is not JSON",
    ]);
  });

  /** An answer whose body fails when it is read or cancelled. */
  const broken = (status: number, headers: Record<string, string> = {}): Response =>
    new Response(
      new ReadableStream({
        start: (controller) => {
          controller.error(new TypeError("terminated"));
        },
      }),
      { status, headers },
    );

  it("refuses an answer whose body ends before it is read, naming the call", async () => {
    const api = client(stub(() => broken(201)).fetch);
    expect(await failure(api.post(api.url("/x"), {}, parse))).toEqual([
      "probe fetch: POST /x: 201 the response ended early: terminated",
    ]);
    expect(await failure(api.get(api.url("/x"), parse))).toEqual([
      "probe fetch: GET /x: 201 the response ended early: terminated",
    ]);
  });

  it("decides access, rate limit and redirect by status and headers when the body fails", async () => {
    const denied = client(stub(() => broken(403)).fetch);
    expect(await failure(denied.post(denied.url("/x"), {}, parse))).toEqual([
      "probe fetch: POST /x: 403 the response ended early: terminated",
      "probe fetch: the token needs read access to Pull requests",
    ]);
    const limited = client(stub(() => broken(429, { "retry-after": "60" })).fetch);
    const error: unknown = await limited
      .post(limited.url("/x"), {}, parse)
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(RateLimited);
    expect(error).toMatchObject({ call: "POST /x: 429", resetAt: "1970-01-01T00:01:00.000Z" });
    const moved = client(stub(() => broken(307, { location: `${BASE}/y` })).fetch);
    expect(await failure(moved.post(moved.url("/x"), {}, parse))).toEqual([
      "probe fetch: POST /x: 307 redirect not followed (a POST, PATCH or PUT, or more than 3 in a row)",
    ]);
  });

  it("blanks the token in an error message before the message is cut", async () => {
    // 201 characters: the cut at 199 would fall inside the token `tok-1`.
    const message = `${"y".repeat(195)} tok-1`;
    const shown = `${"y".repeat(195)} ***`;
    const rest = client(
      stub(() => new Response(JSON.stringify({ message }), { status: 422 })).fetch,
    );
    expect(await failure(rest.post(rest.url("/x"), {}, parse))).toEqual([
      `probe fetch: POST /x: 422 ${shown}`,
    ]);
    const graphql = client(
      stub(() => new Response(JSON.stringify({ errors: [{ message }] }))).fetch,
    );
    expect(await failure(graphql.graphql(graphql.url("/graphql"), {}, parse))).toEqual([
      `probe fetch: POST /graphql: 200 ${shown}`,
    ]);
  });
});
