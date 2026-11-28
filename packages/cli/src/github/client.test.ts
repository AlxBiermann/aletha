import { GithubResponseError } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { CallBudgetSpent, GithubApi, GithubFailure, RateLimited, githubToken } from "./index.ts";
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
      `probe fetch: ${method} /x: 302 redirect not followed (a POST, or more than 3 in a row)`;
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
      [`${BASE}/y`, "redirect not followed (a POST, or more than 3 in a row)"],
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
      "probe fetch: POST /x: 307 redirect not followed (a POST, or more than 3 in a row)",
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
