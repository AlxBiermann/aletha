// The HTTP calls of the CLI's GitHub commands: the only code of the product that talks to GitHub.
import { GithubResponseError, graphqlError, nextLink } from "@aletha/core";

/** The `fetch` the client calls: Node's built-in one, or a stub in tests. */
export type FetchFn = (url: URL, init: RequestInit) => Promise<Response>;

/** Same-origin redirects of a GET followed in a row before the command gives up. */
const MAX_REDIRECTS = 3;
/** Characters of an error message from the API that are printed. */
const MESSAGE_MAX = 200;

/** A refusal of the client or the token lookup: the lines to print, each naming the command. */
export class GithubFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.name = "GithubFailure";
    this.lines = lines;
  }
}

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

/**
 * The client's `maxCalls` would be exceeded by the next request, which is not sent: a stop the
 * command set itself, which it handles like GitHub's rate limit (`call` has no status, `resetAt`
 * is null).
 */
export class CallBudgetSpent extends RateLimited {
  /** The budget that is spent: every request of the command so far. */
  readonly maxCalls: number;

  constructor(call: string, maxCalls: number) {
    super(call, null);
    this.name = "CallBudgetSpent";
    this.message = `${call} not sent: all ${String(maxCalls)} calls of the budget are made`;
    this.maxCalls = maxCalls;
  }
}

/** A mapped response and, for a REST list, the URL of its next page. */
export interface Reply<T> {
  readonly value: T;
  readonly next: URL | null;
}

/** The command using the client: how its messages start, its user agent, the access it needs. */
export interface GithubCaller {
  /** Starts every message, followed by `: ` (`metrics fetch`). */
  readonly command: string;
  /** The `user-agent` header of every request (`aletha-metrics-fetch`). */
  readonly userAgent: string;
  /** What the token needs; printed on 401 and 403 and when no token is set. */
  readonly access: string;
}

/**
 * The client's settings: the caller, the REST base URL, the token, the `fetch` and the clock, and
 * at most how many requests it sends (none: no limit).
 */
export interface GithubApiOptions extends GithubCaller {
  readonly base: string;
  readonly token: string;
  readonly fetch: FetchFn;
  readonly now: () => number;
  readonly maxCalls?: number;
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

/**
 * The `message` of an error body on one line, cut short; null without one. `secret` (the token)
 * is blanked before the cut, so a message that echoes it never shows a part of it.
 */
function errorMessage(json: unknown, secret: string): string | null {
  if (typeof json !== "object" || json === null || !("message" in json)) return null;
  const { message } = json;
  if (typeof message !== "string") return null;
  const blanked = secret === "" ? message : message.replaceAll(secret, "***");
  const line = blanked.replace(/\s+/g, " ").trim();
  return line.length <= MESSAGE_MAX ? line : `${line.slice(0, MESSAGE_MAX - 1)}…`;
}

/** Why a request failed below HTTP: the message of the error's cause, else of the error. */
function reasonOf(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
}

/** Drops a body nobody reads; one that has already failed changes nothing for the caller. */
async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/**
 * The GitHub REST and GraphQL calls of one command, one at a time. The token goes only to the
 * origin of `base`: a redirect or a next page on another origin is refused before anything is
 * sent there. Counts every request in `calls`, a followed redirect too; never retries. A request
 * beyond `maxCalls` is not sent: `CallBudgetSpent` is thrown instead.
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
    const next =
      link === null ? null : this.#urlIn(link, url, `${call}: the Link header's next page`);
    if (next !== null && next.origin !== this.#origin) {
      this.#refuse(
        `${call}: ${String(response.status)} next page on another host (${next.origin}) refused; the token is only sent to the --api-url host`,
      );
    }
    return { value: this.#mapped(call, () => parse(json)), next };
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
      const message = errorMessage(problem, this.#options.token) ?? "GraphQL error";
      this.#refuse(`${call}: ${status} ${message}`);
    }
    return this.#mapped(call, () => parse(json));
  }

  /**
   * POSTs `body` as JSON to the REST `url` and maps the response's JSON with `parse`. Sent once:
   * a redirect is refused and nothing is retried, since a POST sent twice creates twice.
   */
  async post<T>(url: URL, body: object, parse: (json: unknown) => T): Promise<T> {
    const { response, call } = await this.#send("POST", url, JSON.stringify(body));
    const json = await this.#read(response, call);
    return this.#mapped(call, () => parse(json));
  }

  /** Throws a `GithubFailure` of `lines`, each after the command's name. */
  #refuse(...lines: string[]): never {
    throw new GithubFailure(lines.map((line) => `${this.#options.command}: ${line}`));
  }

  /** `parse()`, with a `GithubResponseError` turned into a refusal naming the call and each issue. */
  #mapped<T>(call: string, parse: () => T): T {
    try {
      return parse();
    } catch (error) {
      if (!(error instanceof GithubResponseError)) throw error;
      throw new GithubFailure([
        `${this.#options.command}: ${call}: the response lacks the expected fields:`,
        ...error.issues.map((issue) => `  ${issue}`),
      ]);
    }
  }

  /** `value` as a URL relative to `base`; refuses one that does not parse, naming `what`. */
  #urlIn(value: string, base: URL, what: string): URL {
    return URL.parse(value, base) ?? this.#refuse(`${what} is not a URL`);
  }

  /** Sends one request, following same-origin redirects of a GET; refuses any other redirect. */
  async #send(method: "GET" | "POST", start: URL, body?: string) {
    let url = start;
    for (let hops = 0; ; hops += 1) {
      const call = callName(method, url);
      const { maxCalls } = this.#options;
      if (maxCalls !== undefined && this.calls >= maxCalls)
        throw new CallBudgetSpent(call, maxCalls);
      this.calls += 1;
      const response = await this.#fetch(url, call, {
        method,
        headers: this.#headers(body !== undefined),
        body: body ?? null,
        redirect: "manual",
      });
      if (response.status < 300 || response.status > 399) return { response, call };
      await discard(response);
      url = this.#redirect(response, url, call, method === "GET" && hops < MAX_REDIRECTS);
    }
  }

  /** `fetch`, with a failure to reach the host (DNS, connection, TLS) as a refusal naming the call. */
  async #fetch(url: URL, call: string, init: RequestInit): Promise<Response> {
    try {
      return await this.#options.fetch(url, init);
    } catch (error) {
      return this.#refuse(`${call}: no response: ${reasonOf(error)}`);
    }
  }

  /** The target of the redirect `response` when `follow`; refuses another origin first. */
  #redirect(response: Response, url: URL, call: string, follow: boolean): URL {
    const location = response.headers.get("location");
    const status = String(response.status);
    if (location === null) this.#refuse(`${call}: ${status} without a Location header`);
    const target = this.#urlIn(location, url, `${call}: ${status} the Location header`);
    if (target.origin !== this.#origin) {
      this.#refuse(
        `${call}: ${status} redirect to another host (${target.origin}) refused; the token is only sent to the --api-url host`,
      );
    }
    if (!follow) {
      this.#refuse(
        `${call}: ${status} redirect not followed (a POST, or more than ${String(MAX_REDIRECTS)} in a row)`,
      );
    }
    return target;
  }

  #headers(json: boolean): Record<string, string> {
    return {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${this.#options.token}`,
      "user-agent": this.#options.userAgent,
      "x-github-api-version": "2022-11-28",
      ...(json ? { "content-type": "application/json" } : {}),
    };
  }

  /** Refuses an answer with `first`, then the access the caller needs on 401 and 403. */
  #refuseAnswer(response: Response, first: string): never {
    const denied = response.status === 401 || response.status === 403;
    return this.#refuse(first, ...(denied ? [this.#options.access] : []));
  }

  /** The body of `response`; a connection that ends while it is read is a refusal naming the call. */
  async #body(response: Response, call: string): Promise<string> {
    try {
      return await response.text();
    } catch (error) {
      const status = String(response.status);
      return this.#refuseAnswer(
        response,
        `${call}: ${status} the response ended early: ${reasonOf(error)}`,
      );
    }
  }

  /** The JSON of `response`; a rate limit throws `RateLimited`, any other error a `GithubFailure`. */
  async #read(response: Response, call: string): Promise<unknown> {
    const status = String(response.status);
    // Status and headers decide it, so a rate limit is one also when its body never arrives.
    if (isRateLimit(response)) {
      await discard(response);
      throw new RateLimited(`${call}: ${status}`, resetAt(response, this.#options.now()));
    }
    const text = await this.#body(response, call);
    let json: unknown = undefined;
    try {
      json = JSON.parse(text);
    } catch {
      // Not JSON: an error page or a body this command cannot read; reported below.
    }
    if (response.ok && json !== undefined) return json;
    if (response.ok) this.#refuse(`${call}: ${status} the response is not JSON`);
    const message = errorMessage(json, this.#options.token) ?? response.statusText;
    return this.#refuseAnswer(response, `${call}: ${status} ${message}`);
  }
}
