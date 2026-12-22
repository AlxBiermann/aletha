// The HTTP calls of the CLI's GitHub commands: the only code of the product that talks to GitHub.
import { GithubResponseError, graphqlError, nextLink } from "@aletha/core";

/** The `fetch` the client calls: Node's built-in one, or a stub in tests. */
export type FetchFn = (url: URL, init: RequestInit) => Promise<Response>;

/** Same-origin redirects of a GET followed in a row before the command gives up. */
const MAX_REDIRECTS = 3;
/** Characters of an error message from the API that are printed. */
const MESSAGE_MAX = 200;
/**
 * The waits before the retries of a GET or GraphQL query that got a 5xx or no answer, in order:
 * three tries at most, which outlast a blip of a few seconds, not an outage.
 */
const RETRY_WAITS_MS: readonly number[] = [1000, 2000];
/** Retries of one client in all; beyond them a 5xx or no answer fails at its first try. */
const MAX_RETRIES = 10;
/**
 * How long a try of a retried call may take, its body included, before it counts as no answer:
 * twice the 10 s after which GitHub ends a request itself.
 */
const TRY_TIMEOUT_MS = 20_000;

/**
 * A refusal of the client or the token lookup: the lines to print, each naming the command, and
 * the status when GitHub answered with an error (null: no such answer).
 */
export class GithubFailure extends Error {
  readonly lines: readonly string[];
  readonly status: number | null;

  constructor(lines: readonly string[], status: number | null = null) {
    super(lines.join("\n"));
    this.name = "GithubFailure";
    this.lines = lines;
    this.status = status;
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

/**
 * A 5xx or no answer, after the tries the client made (`call`: `<METHOD> <path>`): a `GithubFailure`
 * a caller may skip where it can do without that call.
 */
export class TransientFailure extends GithubFailure {
  readonly call: string;

  constructor(call: string, line: string) {
    super([line]);
    this.name = "TransientFailure";
    this.call = call;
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
 * The client's settings: the caller, the REST base URL, the token, the `fetch` and the clock, at
 * most how many requests it sends (none: no limit), and the wait before a retry (none: no retry).
 */
export interface GithubApiOptions extends GithubCaller {
  readonly base: string;
  readonly token: string;
  readonly fetch: FetchFn;
  readonly now: () => number;
  readonly maxCalls?: number;
  /** Waits `ms`; when given, a GET or GraphQL query that gets a 5xx or no answer is retried. */
  readonly wait?: (ms: number) => Promise<void>;
}

/** `<method> <path with query>` as printed: never the host or its port. */
function callName(method: string, url: URL): string {
  const path = `${url.pathname}${url.search}`;
  let shown: string;
  try {
    shown = decodeURIComponent(path);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    shown = path;
  }
  return `${method} ${shown}`;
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

/** ` after <n> tries` for a request sent more than once, else nothing. */
const afterTries = (tries: number) => (tries > 1 ? ` after ${String(tries)} tries` : "");

/**
 * The GitHub REST and GraphQL calls of one command, one at a time. The token goes only to the
 * origin of `base`: a redirect or a next page on another origin is refused before anything is
 * sent there. Counts every request in `calls`, a followed redirect and a retry too. With `wait`,
 * a GET or GraphQL query that gets a 5xx or no answer (none within `TRY_TIMEOUT_MS`) is sent
 * again after each wait of `RETRY_WAITS_MS`, at most `MAX_RETRIES` times per client; REST writes
 * and any other answer (a rate limit, 401, 403, 404) are never retried. A 5xx or no answer that is
 * left is a `TransientFailure`. A request beyond `maxCalls` is not sent: `CallBudgetSpent` is
 * thrown instead.
 */
export class GithubApi {
  calls = 0;
  #retries = 0;
  readonly #options: GithubApiOptions;
  readonly #origin: string;

  constructor(options: GithubApiOptions) {
    this.#options = options;
    this.#origin = new URL(options.base).origin;
  }

  /** True while a 5xx or no answer would still be retried: a `wait` given, retries left. */
  get canRetry(): boolean {
    return this.#options.wait !== undefined && this.#retries < MAX_RETRIES;
  }

  /** The URL of `path` (starting with `/`) under the REST base, with `query`. */
  url(path: string, query: Readonly<Record<string, string>> = {}): URL {
    const url = new URL(`${this.#options.base}${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    return url;
  }

  /** GETs `url` and maps its JSON with `parse`; the `Link` header's next page alongside. */
  async get<T>(url: URL, parse: (json: unknown) => T): Promise<Reply<T>> {
    const sent = await this.#send("GET", url, null, true);
    const { response, call } = sent;
    const json = await this.#read(sent);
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
    const sent = await this.#send("POST", url, JSON.stringify(body), true);
    const { response, call } = sent;
    const json = await this.#read(sent);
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
    return this.#write("POST", url, body, parse);
  }

  /** Replaces fields once; a redirect or transient failure must never replay a write. */
  async patch<T>(url: URL, body: object, parse: (json: unknown) => T): Promise<T> {
    return this.#write("PATCH", url, body, parse);
  }

  /** PUTs `body` once, as `post` does: a caller that got no answer reads before it sends again. */
  async put<T>(url: URL, body: object, parse: (json: unknown) => T): Promise<T> {
    return this.#write("PUT", url, body, parse);
  }

  async #write<T>(
    method: "POST" | "PATCH" | "PUT",
    url: URL,
    body: object,
    parse: (json: unknown) => T,
  ) {
    const sent = await this.#send(method, url, JSON.stringify(body), false);
    const json = await this.#read(sent);
    const { call } = sent;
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

  /**
   * Sends one request, following same-origin redirects of a GET; refuses any other redirect.
   * `retry`: a 5xx or no answer is retried as the class says.
   */
  async #send(
    method: "GET" | "POST" | "PATCH" | "PUT",
    start: URL,
    body: string | null,
    retry: boolean,
  ) {
    let url = start;
    for (let hops = 0; ; hops += 1) {
      const call = callName(method, url);
      const init: RequestInit = {
        method,
        headers: this.#headers(body !== null),
        body,
        redirect: "manual",
      };
      const { response, tries } = await this.#tried(url, call, init, retry);
      if (response.status < 300 || response.status > 399) return { response, call, tries };
      await discard(response);
      url = this.#redirect(response, url, call, method === "GET" && hops < MAX_REDIRECTS);
    }
  }

  /** Throws `CallBudgetSpent` when `maxCalls` requests are sent, before the next one (`call`). */
  #budget(call: string): void {
    const { maxCalls } = this.#options;
    if (maxCalls !== undefined && this.calls >= maxCalls) throw new CallBudgetSpent(call, maxCalls);
  }

  /**
   * Sends `init` to `url` until it gets an answer that is not retried; how many tries it took. A
   * retried call gives each try `TRY_TIMEOUT_MS`; a retry `maxCalls` does not cover stops before
   * its wait.
   */
  async #tried(url: URL, call: string, init: RequestInit, retry: boolean) {
    const retried = retry && this.#options.wait !== undefined;
    for (let tries = 1; ; tries += 1) {
      this.#budget(call);
      this.calls += 1;
      const deadline = retried ? { signal: AbortSignal.timeout(TRY_TIMEOUT_MS) } : {};
      const answer = await this.#fetch(url, { ...init, ...deadline });
      const wait = retried ? this.#retryWait(tries, answer) : null;
      if (wait === null) return this.#answered(answer, call, tries);
      if (answer instanceof Response) await discard(answer);
      this.#budget(call);
      this.#retries += 1;
      await this.#options.wait?.(wait);
    }
  }

  /** The wait in ms before trying again after `answer` on try `tries`; null: not retried. */
  #retryWait(tries: number, answer: Response | Error): number | null {
    const ms = RETRY_WAITS_MS[tries - 1];
    const transient = !(answer instanceof Response) || answer.status >= 500;
    return ms !== undefined && transient && this.#retries < MAX_RETRIES ? ms : null;
  }

  /** The response of `answer`; no answer is a `TransientFailure` naming the call and the tries. */
  #answered(answer: Response | Error, call: string, tries: number) {
    if (answer instanceof Response) return { response: answer, tries };
    const line = `${call}: no response: ${reasonOf(answer)}${afterTries(tries)}`;
    throw new TransientFailure(call, `${this.#options.command}: ${line}`);
  }

  /** `fetch`; a failure to reach the host (DNS, connection, TLS) is returned as an `Error`. */
  async #fetch(url: URL, init: RequestInit): Promise<Response | Error> {
    try {
      return await this.#options.fetch(url, init);
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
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
        `${call}: ${status} redirect not followed (a POST, PATCH or PUT, or more than ${String(MAX_REDIRECTS)} in a row)`,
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
    const { status } = response;
    const lines = status === 401 || status === 403 ? [first, this.#options.access] : [first];
    throw new GithubFailure(
      lines.map((line) => `${this.#options.command}: ${line}`),
      status,
    );
  }

  /**
   * The body of `response`; a connection that ends while it is read is a refusal naming the call.
   * When the try's own deadline ended a 2xx or 5xx body, it is a `TransientFailure` instead, which
   * uses up one retry unsent (so the retries bound the time also of bodies that stall).
   */
  async #body(response: Response, call: string): Promise<string> {
    try {
      return await response.text();
    } catch (error) {
      const line = `${call}: ${String(response.status)} the response ended early: ${reasonOf(error)}`;
      const deadline = error instanceof Error && error.name === "TimeoutError";
      if (deadline && (response.ok || response.status >= 500)) {
        this.#retries += 1;
        throw new TransientFailure(call, `${this.#options.command}: ${line}`);
      }
      return this.#refuseAnswer(response, line);
    }
  }

  /**
   * The JSON of the response `sent` after `tries`; a rate limit throws `RateLimited`, a 5xx a
   * `TransientFailure`, any other error a `GithubFailure`.
   */
  async #read(sent: { response: Response; call: string; tries: number }): Promise<unknown> {
    const { response, call } = sent;
    const status = String(response.status);
    // Status and headers decide it, so a rate limit is one also when its body never arrives.
    if (isRateLimit(response)) {
      await discard(response);
      throw new RateLimited(`${call}: ${status}`, resetAt(response, this.#options.now()));
    }
    const text = await this.#body(response, call);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // Not JSON: an error page or a body this command cannot read; reported below.
      json = undefined;
    }
    if (response.ok && json !== undefined) return json;
    if (response.ok) this.#refuse(`${call}: ${status} the response is not JSON`);
    const message = errorMessage(json, this.#options.token) ?? response.statusText;
    const line = `${call}: ${status} ${message}${afterTries(sent.tries)}`;
    if (response.status >= 500) {
      throw new TransientFailure(call, `${this.#options.command}: ${line}`);
    }
    return this.#refuseAnswer(response, line);
  }
}
