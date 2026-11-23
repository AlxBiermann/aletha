// The HTTP calls of `trellis metrics fetch`: the only code of the product that talks to GitHub.
import { GithubResponseError, graphqlError, nextLink } from "@trellis/core";
import { MetricsFailure } from "./git.ts";

/** The `fetch` the client calls: Node's built-in one, or a stub in tests. */
export type FetchFn = (url: URL, init: RequestInit) => Promise<Response>;

/** What the token needs; printed on 401 and 403 and when no token is set. */
export const ACCESS =
  "the token needs read access to Pull requests, Actions and Contents (in a workflow: `permissions: { contents: read, pull-requests: read, actions: read }`)";

/** Same-origin redirects of a GET followed in a row before the command gives up. */
const MAX_REDIRECTS = 3;
/** Characters of an error message from the API that are printed. */
const MESSAGE_MAX = 200;

/** GitHub refused a call for its rate limit: the command stops and never retries. */
export class RateLimited extends Error {
  /** `<METHOD> <path>: <status>` of the refused call. */
  readonly call: string;
  /** When the limit resets, ISO 8601 in UTC; null when GitHub did not say. */
  readonly resetAt: string | null;

  constructor(call: string, resetAt: string | null) {
    super(`${call} rate limit reached`);
    this.name = "RateLimited";
    this.call = call;
    this.resetAt = resetAt;
  }
}

/** A mapped response and, for a REST list, the URL of its next page. */
export interface Reply<T> {
  readonly value: T;
  readonly next: URL | null;
}

/** `<method> <path with query>` as printed: never the host or its port. */
function callName(method: string, url: URL): string {
  const path = `${url.pathname}${url.search}`;
  try {
    return `${method} ${decodeURIComponent(path)}`;
  } catch {
    return `${method} ${path}`;
  }
}

/** True for GitHub's rate limit answers: 429, or 403 with no requests left or a `retry-after`. */
function isRateLimit(response: Response): boolean {
  const { status, headers } = response;
  if (status === 429) return true;
  return (
    status === 403 && (headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0")
  );
}

/** When the rate limit resets, ISO 8601: `retry-after` seconds, else `x-ratelimit-reset`; or null. */
function resetAt(response: Response, now: number): string | null {
  const retryAfter = Number(response.headers.get("retry-after") ?? Number.NaN);
  if (Number.isFinite(retryAfter)) return new Date(now + retryAfter * 1000).toISOString();
  const reset = Number(response.headers.get("x-ratelimit-reset") ?? Number.NaN);
  return Number.isFinite(reset) ? new Date(reset * 1000).toISOString() : null;
}

/** The `message` of an error body on one line, cut short; null without one. */
function errorMessage(json: unknown): string | null {
  if (typeof json !== "object" || json === null || !("message" in json)) return null;
  const { message } = json;
  if (typeof message !== "string") return null;
  const line = message.replace(/\s+/g, " ").trim();
  return line.length <= MESSAGE_MAX ? line : `${line.slice(0, MESSAGE_MAX - 1)}…`;
}

/** `parse()`, with a `GithubResponseError` turned into a refusal naming the call. */
function mapped<T>(call: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (!(error instanceof GithubResponseError)) throw error;
    throw new MetricsFailure([
      `metrics fetch: ${call}: the response lacks the expected fields:`,
      ...error.issues.map((issue) => `  ${issue}`),
    ]);
  }
}

/** `value` as a URL relative to `base`; refuses one that does not parse, naming `what`. */
function urlIn(value: string, base: URL, what: string): URL {
  const url = URL.parse(value, base);
  if (url === null) throw new MetricsFailure([`metrics fetch: ${what} is not a URL`]);
  return url;
}

/** The client's settings: the REST base URL, the token, the `fetch` to call and the clock. */
export interface GithubApiOptions {
  readonly base: string;
  readonly token: string;
  readonly fetch: FetchFn;
  readonly now: () => number;
}

/**
 * The GitHub REST and GraphQL calls of `metrics fetch`, one at a time. The token goes only to the
 * origin of `base`: a redirect or a next page on another origin is refused before anything is
 * sent there. Counts every request in `calls`; never retries.
 */
export class GithubApi {
  calls = 0;
  readonly #options: GithubApiOptions;
  readonly #origin: string;

  constructor(options: GithubApiOptions) {
    this.#options = options;
    this.#origin = new URL(options.base).origin;
  }

  /** The URL of `path` (starting with `/`) under the REST base, with `query`. */
  url(path: string, query: Readonly<Record<string, string>> = {}): URL {
    const url = new URL(`${this.#options.base}${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    return url;
  }

  /** GETs `url` and maps its JSON with `parse`; the `Link` header's next page alongside. */
  async get<T>(url: URL, parse: (json: unknown) => T): Promise<Reply<T>> {
    const { response, call } = await this.#send("GET", url);
    const json = await this.#read(response, call);
    const link = nextLink(response.headers.get("link"));
    const next = link === null ? null : urlIn(link, url, `${call}: the Link header's next page`);
    if (next !== null && next.origin !== this.#origin) {
      throw new MetricsFailure([
        `metrics fetch: ${call}: ${String(response.status)} next page on another host (${next.origin}) refused; the token is only sent to the --api-url host`,
      ]);
    }
    return { value: mapped(call, () => parse(json)), next };
  }

  /** POSTs the GraphQL `query` with `variables` to `url` and maps its JSON with `parse`. */
  async graphql<T>(url: URL, body: Readonly<Record<string, unknown>>, parse: (json: unknown) => T) {
    const { response, call } = await this.#send("POST", url, JSON.stringify(body));
    const json = await this.#read(response, call);
    const problem = graphqlError(json);
    const status = String(response.status);
    if (problem?.rateLimited === true) {
      throw new RateLimited(`${call}: ${status}`, resetAt(response, this.#options.now()));
    }
    if (problem !== null) {
      throw new MetricsFailure([
        `metrics fetch: ${call}: ${status} ${errorMessage(problem) ?? "GraphQL error"}`,
      ]);
    }
    return mapped(call, () => parse(json));
  }

  /** Sends one request, following same-origin redirects of a GET; refuses any other redirect. */
  async #send(method: "GET" | "POST", start: URL, body?: string) {
    let url = start;
    for (let hops = 0; ; hops += 1) {
      const call = callName(method, url);
      this.calls += 1;
      const response = await this.#fetch(url, call, {
        method,
        headers: this.#headers(body !== undefined),
        body: body ?? null,
        redirect: "manual",
      });
      if (response.status < 300 || response.status > 399) return { response, call };
      await response.body?.cancel();
      url = this.#redirect(response, url, call, method === "GET" && hops < MAX_REDIRECTS);
    }
  }

  /** `fetch`, with a failure to reach the host (DNS, connection, TLS) as a refusal naming the call. */
  async #fetch(url: URL, call: string, init: RequestInit): Promise<Response> {
    try {
      return await this.#options.fetch(url, init);
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new MetricsFailure([`metrics fetch: ${call}: no response: ${reason}`]);
    }
  }

  /** The target of the redirect `response` when `follow`; refuses another origin first. */
  #redirect(response: Response, url: URL, call: string, follow: boolean): URL {
    const location = response.headers.get("location");
    const status = String(response.status);
    if (location === null) {
      throw new MetricsFailure([`metrics fetch: ${call}: ${status} without a Location header`]);
    }
    const target = urlIn(location, url, `${call}: ${status} the Location header`);
    if (target.origin !== this.#origin) {
      throw new MetricsFailure([
        `metrics fetch: ${call}: ${status} redirect to another host (${target.origin}) refused; the token is only sent to the --api-url host`,
      ]);
    }
    if (!follow) {
      throw new MetricsFailure([
        `metrics fetch: ${call}: ${status} redirect not followed (a POST, or more than ${String(MAX_REDIRECTS)} in a row)`,
      ]);
    }
    return target;
  }

  #headers(json: boolean): Record<string, string> {
    return {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${this.#options.token}`,
      "user-agent": "trellis-metrics-fetch",
      "x-github-api-version": "2022-11-28",
      ...(json ? { "content-type": "application/json" } : {}),
    };
  }

  /** The JSON of `response`; a rate limit throws `RateLimited`, any other error a `MetricsFailure`. */
  async #read(response: Response, call: string): Promise<unknown> {
    const text = await response.text();
    let json: unknown = undefined;
    try {
      json = JSON.parse(text);
    } catch {
      // Not JSON: an error page or a body this command cannot read; reported below.
    }
    const status = String(response.status);
    if (response.ok && json !== undefined) return json;
    if (response.ok) {
      throw new MetricsFailure([`metrics fetch: ${call}: ${status} the response is not JSON`]);
    }
    if (isRateLimit(response)) {
      throw new RateLimited(`${call}: ${status}`, resetAt(response, this.#options.now()));
    }
    const lines = [
      `metrics fetch: ${call}: ${status} ${errorMessage(json) ?? response.statusText}`,
    ];
    if (response.status === 401 || response.status === 403) lines.push(`metrics fetch: ${ACCESS}`);
    throw new MetricsFailure(lines);
  }
}
